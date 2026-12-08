import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { EXAMPLE_LESSON } from '../cli/src/guide.mjs';
import { loadAndValidateInput } from '../cli/src/validate.mjs';
import { createLocalTuringServer } from '../cli/src/server.mjs';
import { createFileStreamStore, streamFilePath } from '../cli/src/store.mjs';
import { publishOnce } from '../cli/src/daemon.mjs';
import { createLocalStreamRouter } from '../server/stream-local.mjs';
import { StreamRelayCore } from '../worker/stream-relay-core.mjs';
import { STREAM_MAX_BYTES, streamCourseRevision } from '../worker/stream-protocol.mjs';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI_BIN = join(ROOT, 'cli/bin/turing.mjs');

async function makeFakeAssets(dir) {
  await mkdir(join(dir, 'assets'), { recursive: true });
  await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>Turing Test Viewer</body></html>');
  await writeFile(join(dir, 'assets/app.js'), 'console.log("ok");');
}

async function runCliBin(args, env = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      env: { ...process.env, ...env },
      timeout: 15_000,
    });
    return { code: 0, stdout, stderr };
  } catch (cause) {
    return {
      code: cause.code ?? 1,
      stdout: cause.stdout ?? '',
      stderr: cause.stderr ?? '',
    };
  }
}

async function openSse(url) {
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  return {
    async next(timeoutMs = 3000) {
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SSE read timeout')), timeoutMs);
        timer.unref?.();
      });
      try {
        return await Promise.race([
          (async () => {
            for (;;) {
              const idx = buf.indexOf('\n\n');
              if (idx !== -1) {
                const chunk = buf.slice(0, idx);
                buf = buf.slice(idx + 2);
                const m = chunk.match(/^data: (.+)$/m);
                if (m) return JSON.parse(m[1]);
                continue;
              }
              const { done, value } = await reader.read();
              if (done) return null;
              buf += decoder.decode(value, { stream: true });
            }
          })(),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => reader.cancel().catch(() => {}),
  };
}

test('CLI validation enforces schema, stream envelope ceiling, safe diagnostics, and collision-free stream IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turing-cli-val-'));
  try {
    const bareFile = join(dir, 'api-gateway.json');
    await writeFile(bareFile, JSON.stringify(EXAMPLE_LESSON));
    const bare = await loadAndValidateInput(bareFile);
    assert.equal(bare.streamId, 'api-gateway');
    assert.equal(bare.session.sessionId, 'api-gateway');
    assert.equal(bare.stats.diagrams, 2);
    assert.equal(bare.stats.nodes, 15);
    assert.equal(bare.stats.steps, 3);
    assert.equal(bare.stats.points, 6);
    assert.deepEqual(bare.warnings, [], 'Built-in EXAMPLE_LESSON must pass with zero warnings');

    // Distinct non-ASCII filenames must not collide on "default".
    const zh1 = join(dir, '架构图.json');
    const zh2 = join(dir, '调度流程.json');
    await writeFile(zh1, JSON.stringify(EXAMPLE_LESSON));
    await writeFile(zh2, JSON.stringify(EXAMPLE_LESSON));
    const r1 = await loadAndValidateInput(zh1);
    const r2 = await loadAndValidateInput(zh2);
    assert.notEqual(r1.streamId, 'default');
    assert.notEqual(r1.streamId, r2.streamId);

    // Case-variant stream IDs map to distinct on-disk paths.
    assert.notEqual(
      streamFilePath(dir, 'Demo').toLowerCase(),
      streamFilePath(dir, 'demo').toLowerCase(),
    );

    // Whitespace sessionId must fail validate (matches publisher rules).
    const badSession = join(dir, 'bad-session.json');
    await writeFile(badSession, JSON.stringify({ sessionId: 'has space', lesson: EXAMPLE_LESSON }));
    await assert.rejects(() => loadAndValidateInput(badSession), /Invalid sessionId/);

    // Payload that fits raw file limit but exceeds stream publish envelope ceiling must fail validate.
    const nearLimit = JSON.parse(JSON.stringify(EXAMPLE_LESSON));
    nearLimit.steps[0].narration = '';
    const baseRawSize = Buffer.byteLength(JSON.stringify({ sessionId: 'near', lesson: nearLimit }));
    nearLimit.steps[0].narration = 'a'.repeat(STREAM_MAX_BYTES - baseRawSize - 40);
    const nearFile = join(dir, 'near-limit.json');
    await writeFile(nearFile, JSON.stringify({ sessionId: 'near', lesson: nearLimit }));
    const rawSize = Buffer.byteLength(JSON.stringify({ sessionId: 'near', lesson: nearLimit }));
    assert.ok(rawSize <= STREAM_MAX_BYTES);
    await assert.rejects(() => loadAndValidateInput(nearFile), /payload-too-large|exceeds/);

    // Broken node: link must fail fast.
    const badLink = JSON.parse(JSON.stringify(EXAMPLE_LESSON));
    badLink.steps[0].narration = 'Broken [ghost](node:does_not_exist) link.';
    const badFile = join(dir, 'bad-link.json');
    await writeFile(badFile, JSON.stringify(badLink));
    await assert.rejects(() => loadAndValidateInput(badFile), /does_not_exist/);

    // Malformed JSON error must not echo sensitive snippet from file.
    const badJson = join(dir, 'broken.json');
    await writeFile(badJson, '{ "SUPER_SECRET_SENTINEL_12345": ');
    await assert.rejects(
      () => loadAndValidateInput(badJson),
      err => !String(err.message).includes('SUPER_SECRET_SENTINEL_12345'),
    );

    // Invalid explicit streamId must fail fast.
    await assert.rejects(() => loadAndValidateInput(bareFile, { streamId: '../escape' }), /Invalid --id/);

    // Authoring quality diagnostics + --strict mode (including adversarial normalization edge cases).
    const noisy = JSON.parse(JSON.stringify(EXAMPLE_LESSON));
    noisy.steps[0].focus.push('typo_missing_node'); // input-normalized (strict)
    noisy.steps.reverse(); // out-of-order steps must still match by step.id
    noisy.steps.push({ ...EXAMPLE_LESSON.steps[0], title: 'Dup step' }); // duplicate step id (strict)
    noisy.nodes[0].takeaway = 'This takeaway exceeds twelve chars and gets dropped'; // dropped takeaway (strict)
    noisy.nodes[1].module = 'nonexistent_module'; // dropped module ref (strict)
    noisy.diagrams[0].title = 'Very Long Desktop Tab Title Example'; // tab-title-long (advisory, <=40 schema limit)
    noisy.diagrams[1].short = 42; // invalid short type (strict)
    noisy.groups.push({ id: 'g_dup', label: 'Dup Parent', children: ['m_relay'], diagram: 'module', step: 1 }); // multiple-group-parents (strict)
    noisy.groups[2].band = 9; // band-ignored on nested group (advisory)
    noisy.steps.find(s => s.id === 3).points[0].focus.push('m_relay'); // partial off-canvas focus (strict)
    noisy.nodes[0].label = 'Very long node label line one\nline two\nline three\nline four\nline five'; // label-heavy (advisory)
    const noisyFile = join(dir, 'noisy.json');
    await writeFile(noisyFile, JSON.stringify(noisy));
    const noisyRes = await loadAndValidateInput(noisyFile);
    const codes = new Set(noisyRes.warnings.map(w => w.code));
    for (const expected of ['input-normalized', 'multiple-group-parents', 'band-ignored', 'target-off-canvas', 'label-heavy', 'tab-title-long']) {
      assert.ok(codes.has(expected), `Expected warning code ${expected}, got ${[...codes].join(', ')}`);
    }
    const normMsgs = noisyRes.warnings.filter(w => w.code === 'input-normalized').map(w => w.message).join('\n');
    assert.match(normMsgs, /typo_missing_node/, 'Out-of-order step must still catch dropped focus ID');
    assert.match(normMsgs, /Takeaway/, 'Dropped >12-char takeaway must be reported');
    assert.match(normMsgs, /Duplicate effective step id/, 'Duplicate step ID must be reported');
    assert.match(normMsgs, /module reference/, 'Dropped invalid module ref must be reported');

    // Implicit step ID collision, numeric-string step ID collision, and >30 points on implicit-ID step.
    for (const [label, steps] of [
      ['implicit-dup', [{ title: 'First' }, { id: 1, title: 'Dropped' }]],
      ['string-dup', [{ id: '1', title: 'First' }, { id: 1, title: 'Dropped' }]],
      ['implicit-31-points', [{ title: 'Many', points: Array.from({ length: 31 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, text: 'T' })) }]],
    ]) {
      const f = join(dir, `${label}.json`);
      await writeFile(f, JSON.stringify({ title: 'Step Norm', nodes: [{ id: 'n', label: 'N', step: 1 }], edges: [], steps }));
      const strictRun = await runCliBin(['validate', f, '--strict', '--json']);
      assert.equal(strictRun.code, 1, `Expected --strict failure for ${label}`);
      const strictBody = JSON.parse(strictRun.stdout);
      assert.ok(strictBody.warnings.some(w => w.code === 'input-normalized' && w.severity === 'strict'), `Expected strict input-normalized for ${label}`);
    }

    // Empty visual group (only scope note) and zero node: links on multi-step lesson.
    const noLinks = {
      title: 'Zero Links & Wide Band',
      direction: 'TB',
      rootDirection: 'down',
      nodes: [
        { id: 'n1', label: 'Node One', step: 1 },
        { id: 'n2', label: 'Node Two', step: 1 },
        { id: 'n3', label: 'Node Three', step: 1 },
        { id: 'n4', label: 'Node Four', step: 1 },
        { id: 'n5', label: 'Node Five', step: 1 },
        { id: 'n_scope', label: 'Scope note', kind: 'note', role: 'scope', step: 1 },
      ],
      groups: [
        { id: 'g_wide', label: 'Wide Row', children: ['n1', 'n2', 'n3', 'n4', 'n5'], direction: 'LR', band: 1, step: 1 },
        { id: 'g_empty', label: 'Scope Only', children: ['n_scope'], band: 2, step: 1 },
      ],
      edges: [
        { id: 'e1', from: 'n1', to: 'n2', step: 1 },
        { id: 'e2', from: 'n2', to: 'n3', step: 1 },
        { id: 'e3', from: 'n3', to: 'n4', step: 1 },
        { id: 'e4', from: 'n4', to: 'n5', step: 1 },
      ],
      steps: [
        { id: 1, title: 'First step', narration: 'Prose with no canvas links.', focus: ['g_empty'] },
        { id: 2, title: 'Second step', narration: 'More prose with no links.', focus: ['n1', 'n2'] },
      ],
    };
    const noLinksFile = join(dir, 'no-links.json');
    await writeFile(noLinksFile, JSON.stringify(noLinks));
    const noLinksRes = await loadAndValidateInput(noLinksFile);
    const nlCodes = new Set(noLinksRes.warnings.map(w => w.code));
    assert.ok(nlCodes.has('no-node-links'), 'Expected no-node-links warning');
    assert.ok(nlCodes.has('band-row-wide'), 'Expected band-row-wide warning');
    assert.ok(nlCodes.has('target-off-canvas'), 'Expected non-visual empty group in focus to trigger target-off-canvas');

    const relaxedCli = await runCliBin(['validate', noisyFile, '--json']);
    assert.equal(relaxedCli.code, 0);
    assert.equal(JSON.parse(relaxedCli.stdout).ok, true);
    assert.ok(JSON.parse(relaxedCli.stdout).warnings.length >= 8);

    const strictCli = await runCliBin(['validate', noisyFile, '--strict', '--json']);
    assert.equal(strictCli.code, 1);
    assert.equal(JSON.parse(strictCli.stdout).ok, false);

    const strictCleanCli = await runCliBin(['validate', bareFile, '--strict', '--json']);
    assert.equal(strictCleanCli.code, 0);
    assert.equal(JSON.parse(strictCleanCli.stdout).ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('serialized store preserves write order, retries failed saves, and recovers from transient load errors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turing-cli-store-'));
  try {
    // 1. Serialized writes keep call order even when called concurrently.
    const store = createFileStreamStore(dir, 'ordered');
    await Promise.all([store.save('{"v":1}'), store.save('{"v":2}'), store.save('{"v":3}')]);
    assert.equal(await store.load(), '{"v":3}');

    // 2. StreamRelayCore retries save on same revision after an earlier store.save failure.
    let saveAttempts = 0;
    let savedValue = null;
    const flakyStore = {
      async load() { return savedValue; },
      async save(raw) {
        saveAttempts++;
        if (saveAttempts === 1) throw new Error('disk full');
        savedValue = raw;
      },
      async clear() { savedValue = null; },
    };
    const core = new StreamRelayCore({ store: flakyStore });
    const grant = { ownerId: 'turing-local', streamId: 'retry', actorId: 'local-process', read: true, publish: true, expiresAt: Date.now() + 60_000 };
    const lesson = { title: 'Retry Test', nodes: [{ id: 'a', label: 'A' }], edges: [], steps: [] };
    const rev = await streamCourseRevision(lesson);
    const makePubReq = baseRevision => new Request('http://127.0.0.1/api/streams/retry/publish', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        schemaVersion: 1, epoch: core.epoch, publisherId: 'p1', kind: 'snapshot',
        baseRevision, courseRevision: rev, session: { sessionId: 'retry', lesson },
      }),
    });
    const r1 = await core.handle(makePubReq(null), grant);
    assert.equal(r1.status, 202);
    assert.equal(saveAttempts, 1);
    assert.equal(savedValue, null);
    const r2 = await core.handle(makePubReq(rev), grant);
    assert.equal(r2.status, 202);
    assert.equal(saveAttempts, 2);
    assert.ok(savedValue !== null);
    core.dispose();

    // 3. Transient load failure on first restore retries on next request.
    let loadCalls = 0;
    const payload = savedValue.replace(/"streamId":"retry"/g, '"streamId":"transient"');
    const router = createLocalStreamRouter({
      enabled: true,
      ownerId: 'turing-local',
      createStore: () => ({
        async load() {
          loadCalls++;
          if (loadCalls === 1) throw new Error('EIO');
          return payload;
        },
        async save() {},
        async clear() {},
      }),
    });
    const http = await import('node:http');
    const { once } = await import('node:events');
    const srv = http.createServer(async (req, res) => { if (!await router(req, res)) { res.writeHead(404); res.end(); } });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    const origin = `http://127.0.0.1:${srv.address().port}`;
    try {
      const sse1 = await openSse(`${origin}/api/streams/transient/events`);
      const h1 = await sse1.next();
      assert.equal(h1.seq, 0);
      await sse1.close();

      const sse2 = await openSse(`${origin}/api/streams/transient/events`);
      const h2 = await sse2.next();
      const s2 = await sse2.next();
      assert.equal(h2.kind, 'hello');
      assert.equal(s2.kind, 'snapshot');
      assert.equal(s2.session.lesson.title, 'Retry Test');
      assert.equal(loadCalls, 2);
      await sse2.close();
    } finally {
      router.dispose();
      srv.close();
      srv.closeAllConnections();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('local single-port server enforces Host/Origin, blocks symlink escape & /_data, and persists across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turing-cli-srv-'));
  const homeDir = join(dir, 'home');
  const assetsDir = join(dir, 'assets');
  const outsideSecret = join(dir, 'outside.txt');
  await makeFakeAssets(assetsDir);
  await writeFile(outsideSecret, 'OUTSIDE_SECRET');
  await symlink(outsideSecret, join(assetsDir, 'escape.txt'));
  await mkdir(join(assetsDir, '_data'), { recursive: true });
  await writeFile(join(assetsDir, '_data/secret.json'), '{}');

  let srv = await createLocalTuringServer({ homeDir, assetsDir, writeState: false });
  let bound = await srv.listen(0);
  let sse = null;
  try {
    // Health endpoint enforces Origin and does not leak raw directory paths.
    const health = await (await fetch(`${bound.origin}/api/cli/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.service, 'turing-local');
    assert.equal(health.streamsDir, undefined);
    assert.ok(typeof health.homeHash === 'string' && health.homeHash.length === 16);

    const crossOriginHealth = await fetch(`${bound.origin}/api/cli/health`, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(crossOriginHealth.status, 403);

    const crossOriginStreams = await fetch(`${bound.origin}/api/cli/streams`, {
      headers: { origin: 'https://evil.example' },
    });
    assert.equal(crossOriginStreams.status, 403);

    // Static hosting, symlink escape guard, and /_data guard.
    const htmlRes = await fetch(`${bound.origin}/?stream=demo`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Turing Test Viewer/);

    const missingAsset = await fetch(`${bound.origin}/assets/missing.js`);
    assert.equal(missingAsset.status, 404);

    const symlinkRes = await fetch(`${bound.origin}/escape.txt`);
    assert.equal(symlinkRes.status, 404);

    const dataRes = await fetch(`${bound.origin}/%5Fdata/secret.json`);
    assert.equal(dataRes.status, 404);

    const traversal = await fetch(`${bound.origin}/..%2f..%2fetc/passwd`);
    assert.ok([400, 403, 404].includes(traversal.status));

    // First publish succeeds and persists.
    const file1 = join(dir, 'demo.json');
    await writeFile(file1, JSON.stringify(EXAMPLE_LESSON));
    const v1 = await loadAndValidateInput(file1, { streamId: 'demo' });
    const pub1 = await publishOnce({ origin: bound.origin, streamId: 'demo', session: v1.session });
    assert.equal(pub1.courseRevision, v1.revision);

    // Late viewer connects AFTER publisher exited and receives retained snapshot immediately.
    sse = await openSse(`${bound.origin}/api/streams/demo/events`);
    const hello1 = await sse.next();
    assert.equal(hello1.kind, 'hello');
    const snap1 = await sse.next();
    assert.equal(snap1.kind, 'snapshot');
    assert.equal(snap1.session.lesson.title, EXAMPLE_LESSON.title);

    // Second immediate publish succeeds without publisher-busy and live-broadcasts.
    const updatedLesson = { ...EXAMPLE_LESSON, title: 'Updated Gateway Flow' };
    const file2 = join(dir, 'demo-v2.json');
    await writeFile(file2, JSON.stringify(updatedLesson));
    const v2 = await loadAndValidateInput(file2, { streamId: 'demo' });
    const pub2 = await publishOnce({ origin: bound.origin, streamId: 'demo', session: v2.session });
    assert.equal(pub2.courseRevision, v2.revision);

    const snap2 = await sse.next();
    assert.equal(snap2.kind, 'snapshot');
    assert.equal(snap2.session.lesson.title, 'Updated Gateway Flow');

    await sse.close();
    sse = null;
    await srv.close();

    // Restart server from scratch and verify disk-retained replay works on refresh.
    srv = await createLocalTuringServer({ homeDir, assetsDir, writeState: false });
    bound = await srv.listen(0);
    sse = await openSse(`${bound.origin}/api/streams/demo/events`);
    const helloAfter = await sse.next();
    assert.equal(helloAfter.kind, 'hello');
    const snapAfter = await sse.next();
    assert.equal(snapAfter.kind, 'snapshot');
    assert.equal(snapAfter.session.lesson.title, 'Updated Gateway Flow');
  } finally {
    await sse?.close();
    await srv.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI binary end-to-end: concurrent draw starts single daemon, isolated TURING_HOME stop never touches other instance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turing-cli-e2e-'));
  const homeA = join(dir, 'home-a');
  const homeB = join(dir, 'home-b');
  const assetsDir = join(dir, 'assets');
  await makeFakeAssets(assetsDir);
  const envA = { TURING_HOME: homeA, TURING_ASSETS_DIR: assetsDir };
  const envB = { TURING_HOME: homeB, TURING_ASSETS_DIR: assetsDir };

  try {
    const help = await runCliBin(['--help'], envA);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /turing guide/);

    const guideExample = await runCliBin(['guide', '--example'], envA);
    assert.equal(guideExample.code, 0);
    const parsedExample = JSON.parse(guideExample.stdout);
    const file1 = join(dir, 'sample1.json');
    const file2 = join(dir, 'sample2.json');
    await writeFile(file1, JSON.stringify(parsedExample));
    await writeFile(file2, JSON.stringify({ ...parsedExample, title: 'Concurrent Diagram B' }));

    const testPort = 48000 + (process.pid % 5000);
    // Two concurrent draws into the same TURING_HOME must serialize behind server.lock and share one daemon PID.
    const [d1, d2] = await Promise.all([
      runCliBin(['draw', file1, '--id', 'arch-1', '--port', String(testPort), '--json'], envA),
      runCliBin(['draw', file2, '--id', 'arch-2', '--port', String(testPort), '--json'], envA),
    ]);
    assert.equal(d1.code, 0, d1.stderr || d1.stdout);
    assert.equal(d2.code, 0, d2.stderr || d2.stdout);
    const j1 = JSON.parse(d1.stdout);
    const j2 = JSON.parse(d2.stdout);
    assert.equal(j1.server.pid, j2.server.pid);
    assert.equal(j1.server.started !== j2.server.started, true);

    // Stopping an unrelated empty TURING_HOME must report not-running and leave homeA alive.
    const stopB = await runCliBin(['stop', '--json'], envB);
    assert.equal(stopB.code, 0);
    assert.equal(JSON.parse(stopB.stdout).stopped, false);

    const statusA = await runCliBin(['status', '--json'], envA);
    assert.equal(statusA.code, 0);
    assert.equal(JSON.parse(statusA.stdout).running, true);

    const listed = await runCliBin(['list', '--json'], envA);
    assert.equal(listed.code, 0);
    const listedJson = JSON.parse(listed.stdout);
    assert.equal(listedJson.running, true);
    assert.equal(listedJson.streams.length, 2);

    const stopped = await runCliBin(['stop', '--json'], envA);
    assert.equal(stopped.code, 0);
    assert.equal(JSON.parse(stopped.stdout).stopped, true);

    const statusAfter = await runCliBin(['status', '--json'], envA);
    assert.equal(statusAfter.code, 0);
    assert.equal(JSON.parse(statusAfter.stdout).running, false);
  } finally {
    await runCliBin(['stop'], envA).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
