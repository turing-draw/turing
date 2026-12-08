import assert from 'node:assert/strict';
import { startCloudPolling } from '../src/lib/cloud-poll.mjs';
import worker from '../worker/index.mjs';

// Real Worker routes with in-memory KV: no network, credentials or session writes.
for (const pinned of [null, 'test-late']) {
  const values = new Map();
  const session = version => ({ ok: true, test: true, sessionId: 'test-late', updatedAt: version, lesson: { title: version } });
  const point = version => {
    values.set('current', session(version)); values.set('index', [session(version)]);
  };
  const env = {
    SESSIONS: { get: async key => values.get(key) ?? null },
    ASSETS: { fetch: async () => new Response('missing', { status: 404 }) },
  };
  let tick, reads = 0, failProbe = false;
  const doc = new EventTarget(); doc.hidden = false;
  const live = { rev: '', checks: 0, applied: 0, lastApplyMs: 0 };
  const requests = [];
  const fetchImpl = async (path, options) => {
    requests.push(path);
    if (path.includes('source=body') && failProbe) { failProbe = false; throw new Error('offline'); }
    if (path.startsWith('/api/rev')) assert.equal(options.cache, 'no-store');
    return worker.fetch(new Request('https://test.example' + path), env);
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const check = async () => { tick(); await settle(); };
  const suffix = pinned === null ? '' : `?session=${pinned}`;
  point('1'); values.set('session:test-late', session('1'));
  const stop = startCloudPolling(async () => {
    reads++;
    const res = await fetchImpl('/api/session/current' + suffix);
    if (!res.ok) throw new Error('full unavailable');
    return res.json();
  }, { session: pinned, doc, live, fetchImpl, setIntervalImpl: fn => { tick = fn; return 1; }, clearIntervalImpl: () => {} });
  await settle();
  assert.equal(live.rev, 'test-late|1');
  point('2'); await check();
  assert.equal(reads, 2, '漂移指针只补拉一次正文');
  for (let i = 0; i < 20; i++) await check();
  assert.equal(reads, 2, '指针与正文持续不一致时不反复下载完整会话');
  values.set('session:test-late', session('2'));
  await check();
  assert.equal(live.rev, 'test-late|2', `${pinned ?? 'current'}：正文晚到后必须收敛`);
  assert.equal(reads, 3, '正文变化只下载一次');
  const probes = requests.filter(url => url.includes('source=body')).length;
  await check();
  assert.equal(requests.filter(url => url.includes('source=body')).length, probes, '收敛后恢复小键轮询');
  assert.equal(reads, 3);

  point('3'); await check(); failProbe = true;
  values.set('session:test-late', session('3')); await check();
  assert.equal(live.rev, 'test-late|2', '探测失败保持当前正文');
  await check(); assert.equal(live.rev, 'test-late|3', '探测失败后继续重试');
  point('4'); await check();
  doc.hidden = true; const hidden = requests.length; await check();
  assert.equal(requests.length, hidden, '隐藏时不发探测');
  values.set('session:test-late', session('4'));
  doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange')); await settle();
  assert.equal(live.rev, 'test-late|4', '恢复可见后收敛');
  stop(); const stopped = requests.length; await check();
  assert.equal(requests.length, stopped, '停止后不发探测');
}
console.log('PASS cloud-poll convergence: current / pinned / drift / late body / recovery / visibility / stop');
