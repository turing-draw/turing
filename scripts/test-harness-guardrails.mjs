import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSecrets } from './check-no-secrets.mjs';
import { checkDtsParity } from './check-dts-parity.mjs';
import { isForbiddenJsonKey } from '../shared/constants.ts';
import {
  courseContentRevision,
  isValidatedCourseSession,
  prepareCourseCacheRecord,
  validateCourseSession,
} from '../src/lib/course-cache-schema.mjs';
import { CourseStreamPublisher } from '../shared/node/course-stream-publisher.mjs';
import { classifyReleaseResults } from './lib/release-gate.mjs';
import { assertStreamJSON } from '../worker/stream-protocol.mjs';

// 1. Secret scanner catches key headers, live token patterns, JWTs and secret filenames.
const pem = '-----BEGIN ' + 'PRIVATE KEY-----\nabc\n-----END ' + 'PRIVATE KEY-----';
const pat = 'ghp_' + 'A'.repeat(36);
const jwt = 'eyJ' + 'abcdefghij' + '.eyJ' + 'klmnopqrst' + '.' + 'uvwxyz012345';
assert.ok(checkSecrets(pem, 'src/foo.ts').length > 0, 'detects PEM private key');
assert.ok(checkSecrets(`const k = "${pat}";`, 'src/foo.ts').length > 0, 'detects GitHub PAT');
assert.ok(checkSecrets(`const t = "${jwt}";`, 'src/foo.ts').length > 0, 'detects JWT in non-test files');
assert.ok(checkSecrets('FOO=1', '.env.local').length > 0, 'blocks .env.local filename');
assert.ok(checkSecrets('FOO=1', '.dev.vars.staging').length > 0, 'blocks Wrangler env-specific .dev.vars.*');
assert.deepEqual(checkSecrets('FOO=1', '.env.example'), [], 'allows .env.example');
assert.deepEqual(checkSecrets('export const x = 42;', 'src/foo.ts'), [], 'passes clean source');

// 2. AST .d.mts <-> .mjs export parity check passes repo and catches drift.
const repoParity = checkDtsParity();
assert.deepEqual(repoParity.errors, [], `src/lib parity: ${repoParity.errors.join('; ')}`);
assert.ok(repoParity.checked >= 23);

const dir = mkdtempSync(join(tmpdir(), 'turing-dts-parity-'));
try {
  writeFileSync(join(dir, 'sample.mjs'), 'export const a = 1; export function b() {}');
  writeFileSync(join(dir, 'sample.d.mts'), 'export const a: number; export const ghost: string;');
  const drift = checkDtsParity(dir);
  assert.equal(drift.errors.length, 2, 'reports both missing and extra .d.mts exports');
  assert.match(drift.errors[0], /漏声明导出 b/);
  assert.match(drift.errors[1], /不存在的导出 ghost/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// 3. Unified secret key blacklist catches keys from both previously-diverged lists.
for (const key of ['set-cookie', 'api_token', 'secretApiKey', 'passwd', 'auth_token', 'secret', '__proto__']) {
  assert.equal(isForbiddenJsonKey(key), true, `rejects ${key}`);
  assert.throws(() => assertStreamJSON({ [key]: 'x' }), /forbidden-field/);
}
assert.equal(isForbiddenJsonKey('title'), false);
assert.equal(isForbiddenJsonKey('takeaway'), false);

// 4. Single-boundary validation returns deeply frozen, O(1)-revalidated session & cached revision.
const raw = {
  sessionId: 'harness-check',
  title: 'Test',
  lesson: {
    title: 'Test',
    direction: 'TB',
    nodes: [{ id: 'a', label: 'A', shape: 'rectangle', step: 1 }],
    edges: [],
    groups: [],
    steps: [{ id: 1, title: 'Step 1', narration: 'Body', focus: ['a'] }],
  },
};
const validated = validateCourseSession(raw);
assert.equal(isValidatedCourseSession(validated), true);
assert.equal(isValidatedCourseSession(raw), false);
assert.strictEqual(validateCourseSession(validated), validated, 'reuses already-validated frozen reference');
assert.throws(() => { validated.lesson.title = 'mutated'; }, TypeError, 'validated session is deeply frozen');
const rev1 = await courseContentRevision(validated.lesson);
const rev2 = await courseContentRevision(validated.lesson);
assert.equal(rev1, rev2);
assert.match(rev1, /^[a-f0-9]{64}$/);
const tampered = structuredClone(validated);
tampered.lesson.secret = 'oops';
assert.equal(isValidatedCourseSession(tampered), false);
assert.throws(() => validateCourseSession(tampered), /forbidden field|invalid-course|unsafe-course-field/i);

// 5. Getter-swapping cannot bypass prepareCourseCacheRecord fast path.
let reads = 0;
const sneaky = { format: 1, scope: { ownerId: 'o', streamId: 's' }, courseRevision: rev1 };
Object.defineProperty(sneaky, 'session', {
  enumerable: true,
  get() { return reads++ === 0 ? validated : tampered; },
});
assert.throws(() => prepareCourseCacheRecord(sneaky), /accessors|invalid-course/i);

// 6. Publisher fast path enforces streamIdOK on cache-validated sessions (e.g. spaces in sessionId).
const spacedSession = validateCourseSession({ ...raw, sessionId: 'has space' });
assert.equal(isValidatedCourseSession(spacedSession), true);
assert.throws(
  () => new CourseStreamPublisher({ endpoint: 'http://127.0.0.1:8787/api/streams/default', session: spacedSession }),
  /invalid-session/,
);

// 7. Strict default release-gate policy still enforces deck-card-aim assertion completeness.
assert.equal(classifyReleaseResults([{ name: 'deck-card-aim', ok: true }]).requiredGreen, false);
assert.equal(classifyReleaseResults([{ name: 'deck-card-aim', ok: true, assertions: [] }]).requiredGreen, false);

console.log('PASS harness-guardrails: secrets, dts-parity, unified key guard, frozen single-boundary validation, strict release-gate');
