import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { streamIdOK } from '../../worker/stream-protocol.mjs';

export const DEFAULT_OWNER_ID = 'turing-local';
export const DEFAULT_PORT = 4789;
const LOCK_STALE_MS = 15_000;

export function resolveHomeDir(env = process.env) {
  const custom = env.TURING_HOME?.trim();
  return resolve(custom || join(homedir(), '.turing'));
}

export function homeDirHash(homeDir) {
  return createHash('sha256').update(resolve(homeDir)).digest('hex').slice(0, 16);
}

export function streamsDirPath(homeDir) {
  return join(homeDir, 'streams');
}

export function serverStatePath(homeDir) {
  return join(homeDir, 'server.json');
}

export function serverLockPath(homeDir) {
  return join(homeDir, 'server.lock');
}

export function serverLogPath(homeDir) {
  return join(homeDir, 'server.log');
}

export async function ensureHomeLayout(homeDir) {
  await mkdir(homeDir, { recursive: true, mode: 0o700 });
  await mkdir(streamsDirPath(homeDir), { recursive: true, mode: 0o700 });
}

async function atomicWriteFile(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  await writeFile(tmpPath, content, { mode: 0o600 });
  try {
    await rename(tmpPath, filePath);
  } catch (cause) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw cause;
  }
}

/**
 * Case-safe stream filename: appends an 8-hex SHA-256 suffix of the exact streamId
 * so case-variant stream IDs (e.g. "Demo" vs "demo") never share an inode on APFS/NTFS.
 */
export function streamFilePath(homeDir, streamId) {
  if (!streamIdOK(streamId)) throw new Error(`Invalid stream id: ${streamId}`);
  const suffix = createHash('sha256').update(streamId).digest('hex').slice(0, 8);
  return join(streamsDirPath(homeDir), `${streamId}--${suffix}.json`);
}

/**
 * Local file store matching StreamRelayCore's `{ load, save, clear }` contract.
 * Serializes mutations per stream strictly in call order so concurrent saves can never
 * reorder and regress persisted state.
 */
export function createFileStreamStore(homeDir, streamId) {
  const filePath = streamFilePath(homeDir, streamId);
  let writeChain = Promise.resolve();

  const enqueue = work => {
    const next = writeChain.then(work, work);
    writeChain = next.catch(() => {});
    return next;
  };

  return {
    async load() {
      await writeChain;
      try {
        return await readFile(filePath, 'utf8');
      } catch (cause) {
        if (cause?.code === 'ENOENT') return null;
        throw cause;
      }
    },
    save(raw) {
      return enqueue(async () => {
        await ensureHomeLayout(homeDir);
        await atomicWriteFile(filePath, raw);
        return true;
      });
    },
    clear() {
      return enqueue(async () => {
        await rm(filePath, { force: true });
        return true;
      });
    },
  };
}

export async function listStoredStreams(homeDir) {
  const dir = streamsDirPath(homeDir);
  let names;
  try {
    names = await readdir(dir);
  } catch (cause) {
    if (cause?.code === 'ENOENT') return [];
    throw cause;
  }
  const byId = new Map();
  for (const name of names) {
    if (!name.endsWith('.json') || name.includes('.tmp.')) continue;
    const fullPath = join(dir, name);
    try {
      const [info, raw] = await Promise.all([stat(fullPath), readFile(fullPath, 'utf8')]);
      const record = JSON.parse(raw);
      const lesson = record?.session?.lesson;
      if (!lesson || typeof lesson !== 'object') continue;
      const streamId = typeof record?.scope?.streamId === 'string' && streamIdOK(record.scope.streamId)
        ? record.scope.streamId
        : name.replace(/--[a-f0-9]{8}\.json$/, '').replace(/\.json$/, '');
      if (!streamIdOK(streamId)) continue;
      const entry = {
        streamId,
        sessionId: record.session?.sessionId ?? streamId,
        title: lesson.title || record.session?.title || streamId,
        diagramCount: Array.isArray(lesson.diagrams) && lesson.diagrams.length ? lesson.diagrams.length : 1,
        nodeCount: Array.isArray(lesson.nodes) ? lesson.nodes.length : 0,
        stepCount: Array.isArray(lesson.steps) ? lesson.steps.length : 0,
        courseRevision: typeof record.courseRevision === 'string' ? record.courseRevision : null,
        updatedAt: info.mtime.toISOString(),
        bytes: info.size,
      };
      const prev = byId.get(streamId);
      if (!prev || entry.updatedAt > prev.updatedAt) byId.set(streamId, entry);
    } catch {
      // Ignore corrupt or transient files in listing.
    }
  }
  const items = [...byId.values()];
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.streamId.localeCompare(b.streamId));
  return items;
}

export async function readServerState(homeDir) {
  try {
    const raw = await readFile(serverStatePath(homeDir), 'utf8');
    const data = JSON.parse(raw);
    if (
      !data || typeof data !== 'object'
      || !Number.isInteger(data.pid) || !Number.isInteger(data.port)
      || typeof data.instanceId !== 'string' || !data.instanceId
      || typeof data.homeHash !== 'string' || data.homeHash !== homeDirHash(homeDir)
    ) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

export async function writeServerState(homeDir, state) {
  await ensureHomeLayout(homeDir);
  await atomicWriteFile(serverStatePath(homeDir), JSON.stringify(state, null, 2) + '\n');
}

export async function removeServerStateIfOwned(homeDir, pid, instanceId) {
  const current = await readServerState(homeDir);
  if (!current) return;
  const matchesPid = current.pid === pid;
  const matchesInstance = !instanceId || current.instanceId === instanceId;
  if (matchesPid && matchesInstance) {
    await rm(serverStatePath(homeDir), { force: true }).catch(() => {});
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return cause?.code === 'EPERM';
  }
}

export async function withStartLock(homeDir, work, { timeoutMs = 8000 } = {}) {
  await ensureHomeLayout(homeDir);
  const lockPath = serverLockPath(homeDir);
  const token = `${process.pid}-${randomBytes(6).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = await open(lockPath, 'wx', 0o600);
      try {
        await fd.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
      } finally {
        await fd.close();
      }
      acquired = true;
    } catch (cause) {
      if (cause?.code !== 'EEXIST') throw cause;
      try {
        const raw = await readFile(lockPath, 'utf8');
        const info = JSON.parse(raw);
        const expired = !Number.isFinite(info?.createdAt) || Date.now() - info.createdAt > LOCK_STALE_MS;
        const dead = !isPidAlive(info?.pid);
        if (expired || dead) {
          await rm(lockPath, { force: true }).catch(() => {});
          continue;
        }
      } catch {
        const info = await stat(lockPath).catch(() => null);
        if (!info || Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await rm(lockPath, { force: true }).catch(() => {});
          continue;
        }
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for local Turing server lock (${lockPath}).`, { cause });
      }
      await new Promise(r => setTimeout(r, 80));
    }
  }

  try {
    return await work();
  } finally {
    try {
      const raw = await readFile(lockPath, 'utf8');
      if (JSON.parse(raw)?.token === token) {
        await rm(lockPath, { force: true }).catch(() => {});
      }
    } catch {
      // Already cleaned up
    }
  }
}

export async function openLogHandle(homeDir) {
  await ensureHomeLayout(homeDir);
  return open(serverLogPath(homeDir), 'a', 0o600);
}
