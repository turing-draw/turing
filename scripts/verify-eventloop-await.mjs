// Run npm run verify against isolated local dev/preview services and a test session.
// PORT_RANGE=... node scripts/verify-eventloop-await.mjs
import { spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { validateLesson } from '../src/lib/lesson.mjs';
import { eventloopFixture } from './fixtures/eventloop-await.mjs';
import { freePort } from './lib/preview.mjs';

const lesson = structuredClone(eventloopFixture.lesson);
lesson.diagrams = [{ id: 'flow', title: '链路图' }, { id: 'module', title: '模块图' }];
for (const item of [...lesson.nodes, ...lesson.edges, ...lesson.groups]) item.diagram = 'flow';
lesson.nodes.push({ id: 'module-node', label: '执行模块', diagram: 'module', color: 'blue', step: 2 });
lesson.steps[0].diagram = 'flow';
lesson.steps.push({ id: 2, title: '执行模块', diagram: 'module', narration: '', focus: [] });
const validLesson = validateLesson(lesson);
const fixture = { ...eventloopFixture, lesson: validLesson, layouts: await precomputeLayouts(validLesson), test: true };
const backendPort = await freePort();
const backend = createHttpServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  if (path === '/api/events') { response.writeHead(204); response.end(); return; }
  const body = path === '/api/sessions' ? [] : path === '/api/rev'
    ? { ok: true, sessionId: fixture.sessionId, updatedAt: fixture.updatedAt } : fixture;
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
});
const temp = await mkdtemp(join(tmpdir(), 'eventloop-verify-'));
let dev;
try {
  await new Promise((resolve, reject) => {
    backend.once('error', reject);
    backend.listen(backendPort, '127.0.0.1', resolve);
  });
  const devPort = await freePort();
  process.env.BACKEND_PORT = String(backendPort);
  dev = await createViteServer({ configLoader: 'runner', envDir: temp, cacheDir: join(temp, 'vite-cache'),
    server: { host: '127.0.0.1', port: devPort, strictPort: true } });
  await dev.listen();
  const result = await new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['run', 'verify'], { stdio: 'inherit', env: { ...process.env,
      DEV_PORT: String(devPort), BACKEND_PORT: String(backendPort), TURING_CLOUD_SYNC: '0', LLM_PROVIDER: 'mock' } });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  process.exitCode = result;
} finally {
  await dev?.close();
  await new Promise(resolve => backend.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
