// Run the complete verify against an isolated dev server and a read-only test fixture.
import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { freePort } from './lib/preview.mjs';
import { noteViewFixture } from './fixtures/note-view.mjs';

const fixture = noteViewFixture(JSON.parse(await readFile(new URL('./fixtures/e2e-lesson.json', import.meta.url), 'utf8')));
const backendPort = await freePort();
const backend = createHttpServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/api/events') { response.writeHead(204); response.end(); return; }
  const body = path === '/api/sessions' ? [] : path === '/api/rev'
    ? { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } : fixture;
  response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(body));
});
const temp = await mkdtemp(join(tmpdir(), 'note-view-verify-'));
let dev;
try {
  await new Promise((resolve, reject) => { backend.once('error', reject); backend.listen(backendPort, '127.0.0.1', resolve); });
  const devPort = await freePort();
  process.env.BACKEND_PORT = String(backendPort);
  dev = await createViteServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port: devPort, strictPort: true } });
  await dev.listen();
  const code = await new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['run', 'verify'], { stdio: 'inherit', env: { ...process.env,
      DEV_PORT: String(devPort), BACKEND_PORT: String(backendPort), TURING_CLOUD_SYNC: '0', LLM_PROVIDER: 'mock' } });
    child.once('error', reject); child.once('exit', (status, signal) => resolve(status ?? (signal ? 1 : 0)));
  });
  process.exitCode = code;
} finally {
  await dev?.close();
  await new Promise(resolve => backend.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
