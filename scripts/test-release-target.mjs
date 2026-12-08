import assert from 'node:assert/strict';
import { parseReleaseTarget, assertIsolatedCloudEnv, PRODUCTION_KV_ID, PRODUCTION_URL } from './lib/release-target.mjs';

assert.throws(() => parseReleaseTarget([]), /必须指定/);
assert.throws(() => parseReleaseTarget(['--target', 'staging']), /只能是/);
assert.throws(() => parseReleaseTarget(['--production']), /正式发布须加/);
assert.deepEqual(parseReleaseTarget(['--preview']), { target: 'preview', production: false, approved: false });
assert.deepEqual(parseReleaseTarget(['--target', 'production', '--approve-production']), {
  target: 'production', production: true, approved: true,
});
assert.deepEqual(parseReleaseTarget(['--production'], { TURING_PRODUCTION_APPROVED: '1' }), {
  target: 'production', production: true, approved: true,
});

assert.throws(() => assertIsolatedCloudEnv({}), /缺少隔离配置/);
assert.throws(() => assertIsolatedCloudEnv({
  URL: PRODUCTION_URL, TURING_KV_ID: PRODUCTION_KV_ID, RUN_DIR: '/tmp/x',
}), /禁止真实生产/);
assert.throws(() => assertIsolatedCloudEnv({
  URL: 'https://preview.example/', TURING_KV_ID: PRODUCTION_KV_ID, RUN_DIR: '/tmp/x',
}), /成对/);
const ok = assertIsolatedCloudEnv({
  URL: 'https://turing-ch1-preview.example/', TURING_KV_ID: '00000000000000000000000000000b02', RUN_DIR: '/tmp/x',
});
assert.equal(ok.production, false);
console.log('PASS release-target: preview default / production approval / isolated cloud env');
