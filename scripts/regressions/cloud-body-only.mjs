// Known failing regression, deliberately outside verify's top-level test-*.mjs set.
// Run: node --test scripts/regressions/cloud-body-only.mjs
// Cloud polling is unchanged by the local SSE fix; decide this contract separately.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCloudPolling } from '../../src/lib/cloud-poll.mjs';
import worker from '../../worker/index.mjs';

for (const pinned of [null, 'test-body-only']) test(`body-only update: ${pinned ?? 'current'}`, async () => {
  const snapshot = updatedAt => ({ ok: true, test: true, sessionId: 'test-body-only', updatedAt,
    lesson: { title: updatedAt } });
  const values = new Map([
    ['current', snapshot('1')], ['index', [snapshot('1')]], ['session:test-body-only', snapshot('1')],
  ]);
  const env = {
    SESSIONS: { get: async key => values.get(key) ?? null },
    ASSETS: { fetch: async () => new Response('missing', { status: 404 }) },
  };
  const fetchImpl = path => worker.fetch(new Request('https://test.example' + path), env);
  const live = { rev: '', checks: 0, applied: 0, lastApplyMs: 0 };
  const doc = new EventTarget(); doc.hidden = false;
  let tick;
  const settle = () => new Promise(setImmediate);
  const stop = startCloudPolling(async () => {
    const res = await fetchImpl('/api/session/current' + (pinned === null ? '' : `?session=${pinned}`));
    return res.json();
  }, { session: pinned, doc, live, fetchImpl,
    setIntervalImpl: fn => { tick = fn; return 1; }, clearIntervalImpl: () => {} });
  try {
    await settle();
    await tick(); await settle(); // Confirm that the pointer equals the applied body.
    assert.equal(live.rev, 'test-body-only|1');
    values.set('session:test-body-only', snapshot('2')); // current/index stay at 1.
    for (let i = 0; i < 5; i++) { await tick(); await settle(); }
    assert.equal(live.rev, 'test-body-only|2', 'body-only changes need an explicit cloud detection contract');
  } finally { stop(); }
});
