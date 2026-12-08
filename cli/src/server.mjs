import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalStreamRouter, isLoopbackAddress, localStreamOrigin } from '../../server/stream-local.mjs';
import { streamJSON } from '../../worker/stream-relay-core.mjs';
import {
  DEFAULT_OWNER_ID,
  DEFAULT_PORT,
  createFileStreamStore,
  ensureHomeLayout,
  homeDirHash,
  listStoredStreams,
  removeServerStateIfOwned,
  resolveHomeDir,
  writeServerState,
} from './store.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

export async function resolveAssetsDir(explicitDir) {
  const candidates = [
    explicitDir,
    process.env.TURING_ASSETS_DIR,
    fileURLToPath(new URL('../dist-stream', import.meta.url)),
    fileURLToPath(new URL('../../dist-stream', import.meta.url)),
  ].filter(Boolean).map(p => resolve(p));

  for (const dir of candidates) {
    try {
      await access(join(dir, 'index.html'));
      return dir;
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'Turing viewer assets (dist-stream/index.html) not found. If running from source, run "pnpm run build:stream" first.',
  );
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function isInsideRoot(realRoot, realCandidate) {
  return realCandidate === realRoot || realCandidate.startsWith(realRoot + sep);
}

function isBlockedDataPath(realRoot, realCandidate) {
  const rel = relative(realRoot, realCandidate).toLowerCase();
  return rel === '_data' || rel.startsWith(`_data${sep}`);
}

async function resolveSafeAsset(realRoot, candidate) {
  const realCandidate = await realpath(candidate).catch(() => null);
  if (!realCandidate || !isInsideRoot(realRoot, realCandidate)) return null;
  if (isBlockedDataPath(realRoot, realCandidate)) return { blocked: true };
  const fileStat = await stat(realCandidate).catch(() => null);
  if (!fileStat || !fileStat.isFile()) return null;
  return { path: realCandidate };
}

async function serveStatic(realRoot, req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) {
    sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
  } catch {
    sendJson(res, 400, { ok: false, error: 'invalid-path' });
    return;
  }
  if (pathname.includes('\0')) {
    sendJson(res, 400, { ok: false, error: 'invalid-path' });
    return;
  }

  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const candidate = resolve(realRoot, rel);
  if (!isInsideRoot(realRoot, candidate)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' });
    return;
  }

  let resolved = await resolveSafeAsset(realRoot, candidate);
  if (resolved?.blocked) {
    sendJson(res, 404, { ok: false, error: 'not-found' });
    return;
  }
  if (!resolved) {
    if (extname(rel)) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
    resolved = await resolveSafeAsset(realRoot, join(realRoot, 'index.html'));
    if (!resolved || resolved.blocked) {
      sendJson(res, 404, { ok: false, error: 'not-found' });
      return;
    }
  }

  const target = resolved.path;
  const ext = extname(target).toLowerCase();
  const isImmutable = target.includes(`${sep}assets${sep}`) || target.includes(`${sep}excalidraw-assets${sep}`);
  const body = await readFile(target);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': String(body.byteLength),
    'cache-control': isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') {
    res.end();
  } else {
    res.end(body);
  }
}

export async function createLocalTuringServer({
  homeDir = resolveHomeDir(),
  assetsDir,
  ownerId = DEFAULT_OWNER_ID,
  version = '0.1.0',
  maxStreams = 64,
  writeState = true,
} = {}) {
  const resolvedAssets = await resolveAssetsDir(assetsDir);
  const realAssetsRoot = await realpath(resolvedAssets);
  await ensureHomeLayout(homeDir);

  const instanceId = randomUUID();
  const hHash = homeDirHash(homeDir);

  const streamRouter = createLocalStreamRouter({
    enabled: true,
    ownerId,
    maxStreams,
    createStore: (_owner, streamId) => createFileStreamStore(homeDir, streamId),
  });

  let boundPort = null;
  let ready = false;
  const startedAt = new Date().toISOString();

  const server = http.createServer(async (req, res) => {
    try {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        sendJson(res, 403, { ok: false, error: 'loopback-required' });
        return;
      }
      const pathname = (req.url || '/').split('?')[0];
      if (pathname === '/api/cli/health' || pathname === '/api/cli/streams') {
        try {
          localStreamOrigin(req);
        } catch (cause) {
          sendJson(res, cause?.status ?? 403, { ok: false, error: cause?.code ?? 'forbidden' });
          return;
        }
        if (req.method !== 'GET') {
          sendJson(res, 405, { ok: false, error: 'method-not-allowed' });
          return;
        }
        if (pathname === '/api/cli/health') {
          if (!ready) {
            sendJson(res, 503, { ok: false, error: 'starting' });
            return;
          }
          sendJson(res, 200, {
            ok: true,
            service: 'turing-local',
            pid: process.pid,
            port: boundPort,
            host: '127.0.0.1',
            version,
            ownerId,
            instanceId,
            homeHash: hHash,
            startedAt,
          });
          return;
        }
        const streams = await listStoredStreams(homeDir);
        sendJson(res, 200, { ok: true, streams });
        return;
      }
      if (await streamRouter(req, res)) return;
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        const resp = streamJSON({ ok: false, error: 'not-found' }, 404);
        res.writeHead(resp.status, Object.fromEntries(resp.headers));
        res.end(await resp.text());
        return;
      }
      await serveStatic(realAssetsRoot, req, res);
    } catch {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'internal-error' });
      } else if (!res.destroyed) {
        res.destroy();
      }
    }
  });

  server.on('close', () => streamRouter.dispose());

  let closing = null;

  const closeServer = () => {
    if (closing) return closing;
    ready = false;
    streamRouter.dispose();
    closing = new Promise((resolveClose, rejectClose) => {
      const finish = async err => {
        if (writeState) await removeServerStateIfOwned(homeDir, process.pid, instanceId);
        if (err) rejectClose(err);
        else resolveClose();
      };
      if (!server.listening) {
        void finish(null);
        return;
      }
      const timer = setTimeout(() => server.closeAllConnections(), 1000);
      timer.unref();
      server.close(err => {
        clearTimeout(timer);
        void finish(err);
      });
    });
    return closing;
  };

  return {
    server,
    assetsDir: realAssetsRoot,
    homeDir,
    instanceId,
    async listen(port = DEFAULT_PORT, { fallbackRandom = false } = {}) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`Invalid port: ${port}`);
      }
      const tryBind = candidate => new Promise((resolveBind, rejectBind) => {
        const onErr = err => { server.off('listening', onReady); rejectBind(err); };
        const onReady = () => { server.off('error', onErr); resolveBind(server.address()); };
        server.once('error', onErr);
        server.once('listening', onReady);
        server.listen(candidate, '127.0.0.1');
      });

      let address;
      try {
        address = await tryBind(port);
      } catch (cause) {
        if (fallbackRandom && port !== 0 && cause?.code === 'EADDRINUSE') {
          address = await tryBind(0);
        } else {
          throw cause;
        }
      }
      boundPort = address.port;
      if (writeState) {
        try {
          await writeServerState(homeDir, {
            pid: process.pid,
            port: boundPort,
            host: '127.0.0.1',
            version,
            ownerId,
            instanceId,
            homeHash: hHash,
            startedAt,
          });
        } catch (cause) {
          await closeServer().catch(() => {});
          throw cause;
        }
      }
      ready = true;
      return { host: '127.0.0.1', port: boundPort, origin: `http://127.0.0.1:${boundPort}`, instanceId };
    },
    close: closeServer,
  };
}
