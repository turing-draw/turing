// Check dashed strokes and selected styles with an isolated test fixture.
// Run npm run build:cloud first, then PORT_RANGE=... node scripts/verify-eventloop-style.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { precomputeLayouts } from '../server/layout-precompute.mjs';
import { validateLesson } from '../src/lib/lesson.mjs';
import { eventloopFixture } from './fixtures/eventloop-await.mjs';

const lesson = structuredClone(eventloopFixture.lesson);
lesson.diagrams = [{ id: 'flow', title: '链路图' }, { id: 'module', title: '模块图' }];
for (const item of [...lesson.nodes, ...lesson.edges, ...lesson.groups]) item.diagram = 'flow';
lesson.nodes.push({ id: 'module-node', label: '执行模块', diagram: 'module', color: 'blue', step: 1 });
lesson.steps[0] = { id: 1, title: '事件循环', diagram: 'flow', narration: '开始处理请求。', focus: [] };
lesson.steps.push({ id: 2, title: '返回响应', diagram: 'flow', narration: '协程完成后返回响应。', focus: ['finish'] });
const valid = validateLesson(lesson);
const fixture = { ...eventloopFixture, lesson: valid, layouts: await precomputeLayouts(valid), test: true };
const temp = await mkdtemp(join(tmpdir(), 'eventloop-style-'));
const out = resolve(process.env.EVENTLOOP_STYLE_DIR || '../review/eventloop-await/style');
try {
  await mkdir(out, { recursive: true });
  const file = join(temp, 'fixture.json');
  await writeFile(file, JSON.stringify(fixture));
  const run = async (script, env = {}) => {
    const code = await new Promise((resolve, reject) => {
      const child = spawn('node', [script], { stdio: 'inherit', env: { ...process.env, FIXTURE: file, DIST: 'dist', OUT: out, ...env } });
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    });
    assert.equal(code, 0, `${script} 通过`);
  };
  await run('scripts/shots-dash.mjs', { LABEL: 'await' });
  const dash = JSON.parse(await readFile(join(out, 'dash-await.json'), 'utf8'));
  assert.equal(Object.keys(dash).length, 4);
  for (const [scenario, sources] of Object.entries(dash)) for (const [source, counts] of Object.entries(sources)) {
    assert.equal((counts.dashed || 0) + (counts.dotted || 0), 0, `${scenario} ${source} 不应出现虚线`);
    assert.ok(!source.includes('光晕') && !source.includes('高亮环'), `${scenario} 不应出现额外高亮`);
  }
  console.log('shots-dash OK：日夜 × 两图无新增虚线或高亮环');
  await run('scripts/shots-sel.mjs', { STEP: '返回响应', NODE: 'finish' });
  const selection = JSON.parse(await readFile(join(out, 'sel.json'), 'utf8'));
  assert.equal(Object.keys(selection).length, 5);
  for (const [scenario, state] of Object.entries(selection)) {
    assert.equal(state.extraOverlays, 0, `${scenario} 没有额外高亮环`);
    assert.equal(state.selAfterTap, 0, `${scenario} 点按后无选择框`);
    assert.equal(state.selAfterClick, 0, `${scenario} 点击后无选择框`);
  }
  console.log('shots-sel OK：5 种场景选中常亮、无闪烁、无选择框');
} finally {
  await rm(temp, { recursive: true, force: true });
}
