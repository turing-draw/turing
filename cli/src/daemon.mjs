import { spawn } from 'node:child_process';
import { watchFile, unwatchFile } from 'node:fs';
import { CourseStreamPublisher } from '../../shared/node/course-stream-publisher.mjs';
import {
  homeDirHash,
  openLogHandle,
  readServerState,
  removeServerStateIfOwned,
  serverLogPath,
  withStartLock,
} from './store.mjs';
import { loadAndValidateInput } from './validate.mjs';

const LOCAL_PUBLISHER_ID = 'turing-cli-local';

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return cause?.code === 'EPERM';
  }
}

export async function probeLocalServer(
  port,
  { timeoutMs = 1500, expectedPid, expectedInstanceId, expectedHomeHash } = {},
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/cli/health`, {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.ok !== true || data.service !== 'turing-local' || data.port !== port) return null;
    if (expectedPid !== undefined && data.pid !== expectedPid) return null;
    if (expectedInstanceId !== undefined && data.instanceId !== expectedInstanceId) return null;
    if (expectedHomeHash !== undefined && data.homeHash !== expectedHomeHash) return null;
    return { ...data, origin: `http://127.0.0.1:${port}` };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function findRunningServer(homeDir, preferredPort) {
  const hHash = homeDirHash(homeDir);
  const state = await readServerState(homeDir);
  if (!state) return null;
  if (preferredPort !== undefined && state.port !== preferredPort) return null;
  return await probeLocalServer(state.port, {
    expectedPid: state.pid,
    expectedInstanceId: state.instanceId,
    expectedHomeHash: hHash,
  });
}

export async function ensureLocalServer({
  homeDir,
  cliBin,
  assetsDir,
  port,
  timeoutMs = 6000,
}) {
  const quick = await findRunningServer(homeDir, port);
  if (quick) return { ...quick, started: false };

  return await withStartLock(homeDir, async () => {
    const existing = await findRunningServer(homeDir, port);
    if (existing) return { ...existing, started: false };

    const hHash = homeDirHash(homeDir);
    const logHandle = await openLogHandle(homeDir);
    const args = [cliBin, 'serve', '--daemon'];
    if (port !== undefined) {
      args.push('--port', String(port));
    }
    const env = { ...process.env, TURING_HOME: homeDir };
    if (assetsDir) env.TURING_ASSETS_DIR = assetsDir;

    let child;
    let earlyExit = null;
    try {
      child = spawn(process.execPath, args, {
        detached: true,
        stdio: ['ignore', logHandle.fd, logHandle.fd],
        env,
      });
      child.once('exit', (code, signal) => { earlyExit = { code, signal }; });
      child.once('error', cause => { earlyExit = { error: cause }; });
      child.unref();
    } finally {
      await logHandle.close().catch(() => {});
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (earlyExit) {
        const detail = earlyExit.error
          ? earlyExit.error.message
          : `exit ${earlyExit.code ?? earlyExit.signal}`;
        throw new Error(
          `Local Turing server exited early (${detail}). Inspect logs at: ${serverLogPath(homeDir)}`,
        );
      }
      const state = await readServerState(homeDir);
      if (state && state.pid === child.pid && (port === undefined || state.port === port)) {
        const hit = await probeLocalServer(state.port, {
          timeoutMs: 400,
          expectedPid: child.pid,
          expectedInstanceId: state.instanceId,
          expectedHomeHash: hHash,
        });
        if (hit) return { ...hit, started: true };
      }
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }

    throw new Error(
      `Local Turing server failed to start within ${timeoutMs}ms. Inspect logs at: ${serverLogPath(homeDir)}`,
    );
  });
}

export async function stopLocalServer(homeDir, timeoutMs = 4000) {
  return await withStartLock(homeDir, async () => {
    const state = await readServerState(homeDir);
    if (!state) return { stopped: false, reason: 'not-running' };

    const hHash = homeDirHash(homeDir);
    const probe = await probeLocalServer(state.port, {
      expectedPid: state.pid,
      expectedInstanceId: state.instanceId,
      expectedHomeHash: hHash,
    });
    if (!probe) {
      if (!isPidAlive(state.pid)) {
        await removeServerStateIfOwned(homeDir, state.pid, state.instanceId);
      }
      return { stopped: false, reason: 'not-running' };
    }

    const { pid, port, instanceId } = probe;
    try {
      process.kill(pid, 'SIGTERM');
    } catch (cause) {
      if (cause?.code === 'ESRCH') {
        await removeServerStateIfOwned(homeDir, pid, instanceId);
        return { stopped: true, pid, port };
      }
      throw cause;
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) {
        await removeServerStateIfOwned(homeDir, pid, instanceId);
        return { stopped: true, pid, port };
      }
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }

    throw new Error(`Timed out waiting for Turing server (pid ${pid}) to stop.`);
  });
}

export function buildViewerUrl(origin, streamId) {
  return streamId === 'default'
    ? `${origin}/`
    : `${origin}/?stream=${encodeURIComponent(streamId)}`;
}

export async function publishOnce({ origin, streamId, session, signal }) {
  const endpoint = `${origin}/api/streams/${encodeURIComponent(streamId)}/`;
  const publisher = new CourseStreamPublisher({
    endpoint,
    session,
    publisherId: LOCAL_PUBLISHER_ID,
    signal,
  });
  try {
    const status = await publisher.start();
    return {
      streamId,
      courseRevision: status.courseRevision ?? status.sourceRevision,
      epoch: status.epoch,
    };
  } finally {
    publisher.stop();
    await publisher.transportClosed?.catch(() => {});
  }
}

export async function publishAndWatch({ origin, streamId, filePath, initialSession, onEvent }) {
  const endpoint = `${origin}/api/streams/${encodeURIComponent(streamId)}/`;
  const abort = new AbortController();
  let finish;
  const finished = new Promise(resolveDone => { finish = resolveDone; });
  const stop = () => { abort.abort(); finish(); };
  let pending = false, reading = false, watching = false;
  let lastRevision = null;

  const publisher = new CourseStreamPublisher({
    endpoint,
    session: initialSession,
    publisherId: LOCAL_PUBLISHER_ID,
    signal: abort.signal,
    onStatus: status => {
      if (status.state === 'conflict' || status.state === 'failed') {
        onEvent?.({ type: 'error', message: `Stream ${status.state}: ${status.reason || 'unknown'}` });
        process.exitCode = 1;
        stop();
      }
    },
  });

  const reload = async () => {
    pending = true;
    if (reading || abort.signal.aborted) return;
    reading = true;
    try {
      while (pending && !abort.signal.aborted) {
        pending = false;
        try {
          const next = await loadAndValidateInput(filePath, { streamId });
          if (next.revision === lastRevision) continue;
          await publisher.publishSnapshot(next.session);
          lastRevision = next.revision;
          onEvent?.({ type: 'updated', revision: next.revision, stats: next.stats });
        } catch (cause) {
          if (!abort.signal.aborted) {
            onEvent?.({ type: 'error', message: cause?.message || 'Failed to publish file update' });
          }
        }
      }
    } finally {
      reading = false;
    }
  };

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const status = await publisher.start();
    lastRevision = status.courseRevision ?? status.sourceRevision;
    onEvent?.({ type: 'ready', revision: lastRevision });
    watchFile(filePath, { interval: 400 }, (cur, prev) => {
      if (cur.mtimeMs !== prev.mtimeMs || cur.size !== prev.size || cur.ino !== prev.ino) {
        void reload();
      }
    });
    watching = true;
    // Re-read once after watcher registration so edits during daemon startup are never missed.
    await reload();
    await finished;
  } finally {
    if (watching) unwatchFile(filePath);
    publisher.stop();
    await publisher.transportClosed?.catch(() => {});
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

export function openInBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
