import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const run = (script, env = {}) => spawnSync(process.execPath, [join(root, script)], {
  env: { ...process.env, ...env, // strip defaults
  },
  encoding: 'utf8',
});

// smoke-live
let r = run('slow/smoke-live.mjs', { URL: '', OUT: '' });
// URL empty string still set — delete by using env without URL
r = spawnSync(process.execPath, [join(root, 'slow/smoke-live.mjs')], {
  env: { PATH: process.env.PATH, OUT: '/tmp/x' }, encoding: 'utf8',
});
assert.notEqual(r.status, 0);
assert.match(r.stderr + r.stdout, /必须设置 URL/);

r = spawnSync(process.execPath, [join(root, 'slow/smoke-live.mjs')], {
  env: { PATH: process.env.PATH, URL: 'https://turing.your-subdomain.workers.dev/', OUT: '/tmp/x' }, encoding: 'utf8',
});
assert.notEqual(r.status, 0);
assert.match(r.stderr + r.stdout, /禁止对生产站/);

// anim-frames
r = spawnSync(process.execPath, [join(root, 'anim-frames.mjs')], {
  env: { PATH: process.env.PATH }, encoding: 'utf8',
});
assert.notEqual(r.status, 0);
assert.match(r.stderr + r.stdout, /必须设置 OUT/);

// journey
r = spawnSync(process.execPath, [join(root, 'user-review/journey.mjs')], {
  env: { PATH: process.env.PATH, OUT: '/tmp/journey-out' }, encoding: 'utf8',
});
assert.notEqual(r.status, 0);
assert.match(r.stderr + r.stdout, /必须设置 URL/);

r = spawnSync(process.execPath, [join(root, 'user-review/journey.mjs')], {
  env: { PATH: process.env.PATH, URL: 'https://turing.your-subdomain.workers.dev/', OUT: '/tmp/journey-out' }, encoding: 'utf8',
});
assert.notEqual(r.status, 0);
assert.match(r.stderr + r.stdout, /禁止对生产站/);

// query / default port must still count as production
for (const prod of [
  'https://turing.your-subdomain.workers.dev/?session=lesson-a',
  'https://turing.your-subdomain.workers.dev:443/',
  'https://turing.your-subdomain.workers.dev:443/?session=x',
]) {
  r = spawnSync(process.execPath, [join(root, 'slow/smoke-live.mjs')], {
    env: { PATH: process.env.PATH, URL: prod, OUT: '/tmp/x' }, encoding: 'utf8',
  });
  assert.notEqual(r.status, 0, prod);
  assert.match(r.stderr + r.stdout, /禁止对生产站/, prod);

  r = spawnSync(process.execPath, [join(root, 'user-review/journey.mjs')], {
    env: { PATH: process.env.PATH, URL: prod, OUT: '/tmp/journey-out' }, encoding: 'utf8',
  });
  assert.notEqual(r.status, 0, prod);
  assert.match(r.stderr + r.stdout, /禁止对生产站/, prod);
}

console.log('PASS explicit-target-url: smoke/anim/journey require URL or OUT and block production defaults');
