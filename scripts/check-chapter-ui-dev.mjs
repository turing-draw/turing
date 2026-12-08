// Related browser checks against this worktree's source. No backend or cloud API.
import { createServer } from 'vite';
import { createHarness } from './e2e/harness.mjs';
import { freePort } from './lib/preview.mjs';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

process.env.VITE_TURING_MODE = 'cloud';
process.env.TURING_CLOUD_SYNC = '0';
const specs = process.argv.slice(2);
if (!specs.length) throw Error('用法：node scripts/check-chapter-ui-dev.mjs chapter-navigation [step-motion code-names]，或 --shots');
const server = await createServer({ envDir: false, cacheDir: 'run/.vite-ui', server: { host: '127.0.0.1', port: await freePort() } });
await server.listen();
let harness;
try {
  harness = await createHarness({ base: server.resolvedUrls.local[0] });
  if (specs[0] === '--shots') {
    await (await import('./shots-ch1-master.mjs')).captureChapter(harness);
  } else for (const name of specs) {
    if (!/^[a-z0-9-]+$/.test(name)) throw Error('无效测试名');
    const scope = harness.forSpec(name), started = Date.now();
    try {
      await (await import(`./e2e/specs/${name}.mjs`)).run(scope);
      if (scope.errors.length) throw Error(scope.errors.join('\n'));
      console.log(`PASS ${name} ${Date.now() - started}ms`);
    } catch (error) {
      if (process.env.CH1_UI_OUT) {
        await mkdir(process.env.CH1_UI_OUT, { recursive: true });
        for (const page of scope.pages) await page.screenshot({ path: resolve(process.env.CH1_UI_OUT, `fail-${name}.png`) });
      }
      throw error;
    } finally { await scope.close(); }
  }
} finally { await harness?.close(); await server.close(); }
