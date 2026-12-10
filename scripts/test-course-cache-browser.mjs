// Isolated synthetic courses, actual Chromium IndexedDB. No backend or real cache.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { rolldown } from 'rolldown';
import { teachingCourseRevision } from '../server/teaching-revision.mjs';
import { validateCourseSession } from '../src/lib/course-cache-schema.mjs';
import { legacyCourseStreamFixture } from './fixtures/legacy-course-stream.mjs';
import { NAV_TIMEOUT_MS } from './lib/nav-timeout.mjs';

const deadline = setTimeout(() => { console.error('FAIL course cache browser: 45s deadline'); process.exit(1); }, 45_000);
const temp = await mkdtemp(join(tmpdir(), 'turing-course-cache-'));
let browser, server, bundle;
try {
  const root = fileURLToPath(new URL('../', import.meta.url));
  bundle = await rolldown({ input: 'cache-test-entry', platform: 'browser', plugins: [{ name: 'cache-test-entry',
    resolveId(id) { if (id === 'cache-test-entry') return '\0cache-test-entry'; },
    load(id) { if (id === '\0cache-test-entry') return `
      export * from ${JSON.stringify(join(root, 'src/lib/course-cache.mjs'))};
      export * from ${JSON.stringify(join(root, 'src/lib/course-cache-schema.mjs'))};
      export * from ${JSON.stringify(join(root, 'src/lib/course-stream-state.mjs'))};`; },
  }] });
  await bundle.write({ file: join(temp, 'cache.mjs'), format: 'esm' });
  const source = await readFile(join(temp, 'cache.mjs'));
  server = createServer((req, res) => {
    if (req.url === '/cache.mjs') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(source); }
    else { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<script type="module">import * as api from "/cache.mjs"; window.cacheTest = api;</script>'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const executablePath = process.env.COURSE_CACHE_CHROME || (!existsSync(chromium.executablePath()) && existsSync(chrome) ? chrome : undefined);
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}) });
  const page = await browser.newPage({ locale: 'zh-CN' });
  const pageErrors = []; page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base, { timeout: NAV_TIMEOUT_MS }); await page.waitForFunction(() => window.cacheTest);
  const scope = { ownerId: 'test-owner', streamId: 'test-stream' };
  const makeSnapshot = title => {
    const lesson = { title, nodes: [{ id: 'a', label: 'A' }], edges: [], steps: [{ id: 1, title: 'First', narration: 'Test body' }] };
    return { scope, courseRevision: teachingCourseRevision(lesson), session: { sessionId: 'test-session', lesson } };
  };
  const first = makeSnapshot('First'), next = makeSnapshot('Next');
  assert.equal(await page.evaluate(async first => {
    const { createCourseCache, createCourseStreamState } = window.cacheTest;
    window.courseCache = createCourseCache({ databaseName: 'test-course-cache' });
    window.courseState = createCourseStreamState({ scope: first.scope, cache: window.courseCache });
    return (await window.courseState.applySnapshot(first)).status;
  }, first), 'applied');

  // Reload without a network snapshot: the exact saved content survives, actions do not.
  await page.reload(); await page.waitForFunction(() => window.cacheTest);
  const restored = await page.evaluate(async scope => {
    window.courseCache = window.cacheTest.createCourseCache({ databaseName: 'test-course-cache' });
    window.courseState = window.cacheTest.createCourseStreamState({ scope, cache: window.courseCache });
    const result = await window.courseState.restore(), state = window.courseState.getState();
    return { status: result.status, title: state.applied.session.lesson.title, needsSnapshot: state.needsSnapshot,
      keys: Object.keys(state.applied), sessionKeys: Object.keys(state.applied.session) };
  }, scope);
  assert.equal(restored.status, 'restored'); assert.equal(restored.title, 'First'); assert.equal(restored.needsSnapshot, true);
  assert.deepEqual(restored.keys.sort(), ['courseRevision', 'format', 'scope', 'session']);
  assert.deepEqual(restored.sessionKeys.sort(), ['lesson', 'sessionId', 'title']);
  assert.equal(await page.evaluate(async first => (await window.courseState.applySnapshot(first)).status, first), 'unchanged');

  // Quota failure is deterministic, but happens inside an actual IDB write transaction.
  const quota = await page.evaluate(async next => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('Synthetic quota', 'QuotaExceededError'); };
    let result;
    try { result = await window.courseState.applySnapshot(next); } finally { IDBObjectStore.prototype.put = original; }
    return { result, title: window.courseState.getState().applied.session.lesson.title,
      cached: (await window.courseCache.load(next.scope)).record.session.lesson.title };
  }, next);
  assert.equal(quota.result.code, 'cache-quota'); assert.equal(quota.title, 'First'); assert.equal(quota.cached, 'First');
  assert.equal(await page.evaluate(async ({ first, next }) => {
    await window.courseState.applySnapshot(first);
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('Synthetic delta quota', 'QuotaExceededError'); };
    try {
      return (await window.courseState.applyDelta({ scope: first.scope, sessionId: first.session.sessionId,
        baseRevision: first.courseRevision, courseRevision: next.courseRevision, patch: { lesson: { title: 'Next' } } })).code;
    } finally { IDBObjectStore.prototype.put = original; }
  }, { first, next }), 'cache-quota', 'async CAS callback handles quota without an uncaught browser error');

  // Request success does not mean transaction commit. An abort rolls the whole write back.
  const aborted = await page.evaluate(async next => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args), tx = this.transaction;
      request.addEventListener('success', () => tx.abort()); return request;
    };
    let result;
    try { result = await window.courseState.applySnapshot(next); } finally { IDBObjectStore.prototype.put = original; }
    return { result, title: window.courseState.getState().applied.session.lesson.title,
      cached: (await window.courseCache.load(next.scope)).record.session.lesson.title };
  }, next);
  assert.equal(aborted.result.code, 'cache-io'); assert.equal(aborted.title, 'First'); assert.equal(aborted.cached, 'First');
  assert.equal(await page.evaluate(async next => (await window.courseState.applySnapshot(next)).status, next), 'applied');

  // Exact owner+stream isolation, including same stream ID under another account.
  const isolation = await page.evaluate(async scope => {
    const other = { ...scope, ownerId: 'other-owner' }, stream = { ...scope, streamId: 'other-stream' };
    window.courseState.setScope(other);
    const immediatelyEmpty = window.courseState.getState().applied === null;
    return { immediatelyEmpty, other: await window.courseState.restore(), stream: await window.courseCache.load(stream) };
  }, scope);
  assert.equal(isolation.immediatelyEmpty, true); assert.equal(isolation.other.status, 'miss'); assert.equal(isolation.stream.status, 'miss');

  // Separate cache handles serialize read-modify-write in IDB and reject stale tabs.
  const cas = await page.evaluate(async ({ first, next }) => {
    const api = window.cacheTest, left = api.createCourseCache({ databaseName: 'test-course-cache' });
    const right = api.createCourseCache({ databaseName: 'test-course-cache' });
    const a = { format: 1, ...first }, b = { format: 1, ...next };
    const results = await Promise.all([left.save(a, { expectedRevision: next.courseRevision }), right.save(a, { expectedRevision: next.courseRevision })]);
    const stored = await left.load(first.scope); left.close(); right.close();
    return { results, title: stored.record.session.lesson.title, b };
  }, { first, next });
  assert.equal(cas.results.filter(value => value.status === 'saved').length, 1);
  assert.equal(cas.results.filter(value => value.code === 'cache-conflict').length, 1);
  assert.equal(cas.title, 'First');

  // Deliberately corrupt only this test database; reads report corruption and never delete it.
  const corruption = await page.evaluate(async scope => {
    const api = window.cacheTest;
    const original = await window.courseCache.load(scope);
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('test-course-cache', 1); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const write = value => new Promise((resolve, reject) => { const tx = db.transaction(api.COURSE_CACHE_STORE, 'readwrite'); tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); tx.objectStore(api.COURSE_CACHE_STORE).put(value, api.courseCacheKey(scope)); });
    await write({ ...original.record, courseRevision: 'bad-hash' });
    const wrongHash = await window.courseCache.load(scope);
    await write({ ...original.record, scope: { ...scope, ownerId: 'other-owner' } });
    const wrongOwner = await window.courseCache.load(scope);
    await write('{'); const malformed = await window.courseCache.load(scope); db.close();
    return { wrongHash, wrongOwner, malformed };
  }, scope);
  assert.equal(corruption.wrongHash.status, 'corrupt'); assert.equal(corruption.wrongHash.code, 'revision-mismatch');
  assert.equal(corruption.wrongOwner.status, 'corrupt'); assert.equal(corruption.wrongOwner.code, 'scope-mismatch');
  assert.equal(corruption.malformed.status, 'corrupt');

  const unavailable = await page.evaluate(async first => {
    const cache = window.cacheTest.createCourseCache({ indexedDB: null });
    const state = window.cacheTest.createCourseStreamState({ scope: first.scope, cache });
    const restored = await state.restore(), applied = await state.applySnapshot(first);
    return { restored, applied, empty: state.getState().applied === null };
  }, first);
  assert.equal(unavailable.restored.code, 'cache-unavailable'); assert.equal(unavailable.applied.code, 'cache-unavailable'); assert.equal(unavailable.empty, true);

  // Legacy fields use a separate synthetic database and survive real IDB reloads.
  const legacySession = legacyCourseStreamFixture();
  const legacyScope = { ownerId: 'synthetic-legacy-owner', streamId: 'synthetic-legacy-stream' };
  const legacy = { scope: legacyScope, session: legacySession, courseRevision: teachingCourseRevision(legacySession.lesson) };
  assert.equal(await page.evaluate(async snapshot => {
    const cache = window.cacheTest.createCourseCache({ databaseName: 'test-legacy-cache' });
    const state = window.cacheTest.createCourseStreamState({ scope: snapshot.scope, cache });
    try { return (await state.applySnapshot(snapshot)).status; } finally { state.stop(); cache.close(); }
  }, legacy), 'applied');
  const restoreLegacy = async scope => {
    window.legacyCache = window.cacheTest.createCourseCache({ databaseName: 'test-legacy-cache' });
    window.legacyState = window.cacheTest.createCourseStreamState({ scope, cache: window.legacyCache });
    const result = await window.legacyState.restore();
    return { status: result.status, record: window.legacyState.getState().applied };
  };
  await page.reload(); await page.waitForFunction(() => window.cacheTest);
  const legacyRestored = await page.evaluate(restoreLegacy, legacyScope);
  assert.equal(legacyRestored.status, 'restored');
  assert.deepEqual(legacyRestored.record.session, validateCourseSession(legacySession));
  assert.equal(legacyRestored.record.session.lesson.diagrams[0].flows[0].hops.length, 27);
  const legacyNext = structuredClone(legacySession);
  legacyNext.lesson.diagrams[0].flows[0].hops.reverse();
  legacyNext.lesson.diagrams[0].flows[0].hops[0].label += ' Updated in browser-cache test.';
  legacyNext.lesson.groups[1].refs[0].src = 'synthetic/group-1.py:56';
  const legacyDelta = { scope: legacyScope, sessionId: legacySession.sessionId, baseRevision: legacy.courseRevision,
    courseRevision: teachingCourseRevision(legacyNext.lesson),
    patch: { lesson: { diagrams: legacyNext.lesson.diagrams, groups: legacyNext.lesson.groups } } };
  const deltaResult = await page.evaluate(async ({ snapshot, delta }) => {
    const full = await window.legacyState.applySnapshot(snapshot);
    const changed = await window.legacyState.applyDelta(delta);
    const record = window.legacyState.getState().applied;
    window.legacyState.stop(); window.legacyCache.close();
    return { full: full.status, changed: changed.status, record };
  }, { snapshot: legacy, delta: legacyDelta });
  assert.equal(deltaResult.full, 'unchanged'); assert.equal(deltaResult.changed, 'applied');
  assert.deepEqual(deltaResult.record.session, validateCourseSession(legacyNext));
  await page.reload(); await page.waitForFunction(() => window.cacheTest);
  const deltaRestored = await page.evaluate(restoreLegacy, legacyScope);
  assert.equal(deltaRestored.status, 'restored');
  assert.equal(deltaRestored.record.courseRevision, legacyDelta.courseRevision);
  assert.deepEqual(deltaRestored.record.session, validateCourseSession(legacyNext));
  await page.evaluate(() => { window.legacyState.stop(); window.legacyCache.close(); });
  console.log('PASS legacy Chromium cache: 27 flow hops, repeated/reverse edges, source metadata and group refs survive snapshot/reload/delta/reload');
  assert.deepEqual(pageErrors, []);
  console.log('PASS real Chromium IndexedDB: reload/offline content, atomic commit/abort/quota, owner+stream isolation, CAS conflicts, corrupt hash/scope/JSON, unavailable storage; synthetic courses only');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await bundle?.close(); await rm(temp, { recursive: true, force: true }); clearTimeout(deadline);
}
