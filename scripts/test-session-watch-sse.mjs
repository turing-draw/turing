// Real disk watcher + loopback SSE/HTTP + local refresh coordinator. No cloud writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { mkdtemp, writeFile, rename, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalEvents } from '../src/lib/local-events.mjs';

const root = await mkdtemp(join(tmpdir(), 'turing-watch-sse-'));
process.env.RUN_DIR = root;
process.env.TURING_CLOUD_SYNC = '0';
process.env.LLM_PROVIDER = 'mock';
const originalFetch = globalThis.fetch, originalWatch = fs.watch;
let omitFilename = false, base, server, stopWatcher;
// Keep real fs.watch delivery, but also exercise its documented missing-filename case.
fs.watch = (path, options, listener) => originalWatch(path, options,
  (event, filename) => listener(event, omitFilename ? null : filename));
syncBuiltinESMExports();
globalThis.fetch = (url, options) => {
  assert.ok(base && String(url).startsWith(`${base}/`), 'test may only fetch its own loopback server');
  return originalFetch(url, options);
};
const viewers = [], sources = [];
const waitFor = async (predicate, label) => {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
class Source extends EventTarget {
  closed = false;
  opens = 0;
  events = [];
  constructor(path) {
    super();
    sources.push(this);
    this.request = http.get(base + path, response => {
      assert.equal(response.statusCode, 200);
      assert.match(response.headers['content-type'], /text\/event-stream/);
      this.response = response;
      response.setEncoding('utf8');
      let buffer = '';
      response.on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          if (!type) continue;
          const data = JSON.parse(/^data: (.+)$/m.exec(frame)[1]);
          this.events.push({ type, data });
          this.dispatchEvent(new Event(type));
        }
      });
      response.on('error', () => { if (!this.closed) this.onerror?.(); });
      this.opens++;
      this.dispatchEvent(new Event('open'));
    });
    this.request.on('error', () => { if (!this.closed) this.onerror?.(); });
  }
  close() { this.closed = true; this.response?.destroy(); this.request.destroy(); }
}
function view(id) {
  const viewer = { snapshots: [] }, doc = new EventTarget();
  doc.hidden = false;
  viewer.stop = startLocalEvents(async isCurrent => {
    const response = await fetch(`${base}/api/session/current${id ? `?session=${id}` : ''}`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { status: 'invalid' };
    const snapshot = await response.json();
    if (!isCurrent()) return { status: 'stale' };
    viewer.snapshots.push(snapshot);
    return { status: 'applied' };
  }, { doc, createEventSource: path => new Source(path) });
  viewers.push(viewer);
  viewer.latest = () => viewer.snapshots.at(-1);
  return viewer;
}
const file = session => join(root, 'sessions', `${session.sessionId}.json`);
const write = session => writeFile(file(session), JSON.stringify(session));
try {
  const session = await import('../server/session.mjs');
  ({ server } = await import('../server/index.mjs'));
  const b = await session.createSession('pinned B', { test: true });
  const c = await session.createSession('pinned C', { test: true });
  const a = await session.createSession('current A', { test: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  stopWatcher = await session.startSessionWatcher();
  const pinnedB = view(b.sessionId), pinnedC = view(c.sessionId), current = view();
  await waitFor(() => pinnedB.latest() && pinnedC.latest() && current.latest(), 'initial snapshots');

  // The original bug: only non-current B changes, with A's fingerprint unchanged.
  b.title = b.lesson.title = 'B edited without reconnect';
  b.lesson.steps = [{ id: 1, title: 'New explanation', narration: 'Synthetic test narration', focus: [] }];
  await write(b);
  await waitFor(() => pinnedB.latest()?.title === b.title, 'non-current B disk update');
  assert.equal(current.latest().sessionId, a.sessionId);
  assert.equal(current.latest().title, a.title);
  assert.equal(pinnedC.latest().title, c.title);
  assert.equal((await session.getCurrentSession()).sessionId, a.sessionId);
  assert.equal(pinnedB.latest().steps[0].narration, 'Synthetic test narration');
  assert.ok(sources[0].events.some(({ type, data }) => type === 'lesson-updated' && data.sessionId === b.sessionId && data.reason === 'disk' && data.stepCount === 1 && data.stepId === 1));

  // Atomic saves use a temporary file, then rename over the watched JSON file.
  b.title = b.lesson.title = 'B atomic replacement';
  await writeFile(file(b) + '.tmp', JSON.stringify(b));
  await rename(file(b) + '.tmp', file(b));
  await waitFor(() => pinnedB.latest()?.title === b.title, 'atomic non-current replacement');

  // A pointer event must not overwrite pending B/C invalidations in the same debounce.
  b.title = b.lesson.title = 'B batch'; c.title = c.lesson.title = 'C batch';
  await Promise.all([write(b), write(c)]);
  const pointer = join(root, 'current-session.json');
  await writeFile(pointer, JSON.stringify({ sessionId: a.sessionId }));
  await waitFor(() => pinnedB.latest()?.title === b.title && pinnedC.latest()?.title === c.title, 'all non-current files in a burst');
  assert.equal((await session.getCurrentSession()).sessionId, a.sessionId);

  // Reloading a known pinned session must not suppress a later current switch.
  await writeFile(pointer + '.tmp', JSON.stringify({ sessionId: b.sessionId }));
  await rename(pointer + '.tmp', pointer);
  await waitFor(() => current.latest()?.sessionId === b.sessionId, 'current switches to already-notified B');
  await writeFile(pointer, JSON.stringify({ sessionId: a.sessionId }));
  await waitFor(() => current.latest()?.sessionId === a.sessionId, 'current switches back to A');

  omitFilename = true;
  b.title = b.lesson.title = 'B unnamed fs event';
  await write(b);
  await waitFor(() => pinnedB.latest()?.title === b.title, 'fs.watch event without filename');
  omitFilename = false;

  // A missing current pointer does not make a separately pinned session unreadable.
  await rm(pointer);
  b.title = b.lesson.title = 'B without current';
  await write(b);
  await waitFor(() => pinnedB.latest()?.title === b.title, 'non-current update with no current pointer');
  assert.equal(await session.getCurrentSession(), null);
  assert.equal(sources.length, 3, 'no reconnect was needed for any update');
  assert.ok(sources.every(source => source.opens === 1));

  stopWatcher(); stopWatcher = null;
  const updates = sources[0].events.length;
  b.title = b.lesson.title = 'B after watcher stop';
  await write(b);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(sources[0].events.length, updates, 'stopped watcher emits no later update');
  console.log('PASS session watcher SSE: non-current pinned updates, atomic saves, multi-file bursts, current switches, missing filename/pointer, cleanup; no reconnect or cloud');
} finally {
  stopWatcher?.();
  viewers.forEach(viewer => viewer.stop());
  sources.forEach(source => source.close());
  if (server?.listening) {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }
  globalThis.fetch = originalFetch; fs.watch = originalWatch; syncBuiltinESMExports();
  await rm(root, { recursive: true, force: true });
}
