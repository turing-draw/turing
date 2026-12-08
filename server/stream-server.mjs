import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createLocalStreamRouter } from './stream-local.mjs';

/** Standalone relay only: no AI providers, legacy sessions, disk watcher, course files or cloud sync. */
export function createStreamServer(options = {}) {
  const router = createLocalStreamRouter(options);
  const server = http.createServer(async (req, res) => {
    if (await router(req, res)) return;
    res.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify({ ok: false, error: 'not-found' }));
  });
  server.on('close', () => router.dispose());
  let closing;
  return {
    server,
    listen(port = 8787) {
      if (!Number.isInteger(port) || port < 0 || port > 65535) return Promise.reject(new Error('Invalid PORT'));
      if (closing) return Promise.reject(new Error('Stream server is closed'));
      return new Promise((resolve, reject) => {
        const error = cause => { server.off('listening', ready); reject(cause); };
        const ready = () => { server.off('error', error); resolve(server.address()); };
        server.once('error', error); server.once('listening', ready);
        server.listen(port, '127.0.0.1');
      });
    },
    close() {
      if (closing) return closing;
      router.dispose();
      closing = new Promise((resolve, reject) => {
        if (!server.listening) { resolve(); return; }
        // Cancel relay SSE first; cap cleanup of incomplete HTTP uploads at one second.
        const timer = setTimeout(() => server.closeAllConnections(), 1000);
        timer.unref();
        server.close(error => { clearTimeout(timer); if (error) reject(error); else resolve(); });
      });
      return closing;
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.env.TURING_STREAM_LOCAL !== '1') {
    console.error('本地课程流需要显式设置 TURING_STREAM_LOCAL=1。');
    process.exitCode = 1;
  } else {
    const app = createStreamServer();
    const stop = () => {
      void app.close().catch(() => { process.exitCode = 1; }).finally(() => {
        process.off('SIGINT', stop); process.off('SIGTERM', stop);
      });
    };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    try {
      const rawPort = process.env.PORT ?? '8787';
      if (!/^[0-9]+$/.test(rawPort)) throw new Error('Invalid PORT');
      const address = await app.listen(Number(rawPort));
      console.log(`图灵课程流已启动：http://127.0.0.1:${address.port}`);
    } catch {
      console.error('本地课程流未能启动，请检查 PORT 是否有效且未被占用。');
      process.exitCode = 1;
      stop();
    }
  }
}
