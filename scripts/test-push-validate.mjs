// 真正的 HTTP push；会话和截图都只落在临时目录，云同步禁用。
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { freePort } from './lib/preview.mjs';

const dir = await mkdtemp(join(tmpdir(), 'turing-push-http-'));
// 成功的 push 会访问 snapshot.html；只让它访问本测试的临时服务。
const snapshot = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(`<script>window.snapshotReady=true;window.renderLessonPng=()=>
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/k3sAAAAASUVORK5CYII='</script>`);
});
let child;
// The detached backend must not survive a deadline or an interrupted test.
process.once('exit', () => {
  if (child?.pid && child.exitCode === null && child.signalCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
});
try {
  const snapshotPort = await freePort({ PORT_RANGE: process.env.PORT_RANGE });
  snapshot.listen(snapshotPort, '127.0.0.1');
  await once(snapshot, 'listening');
  const port = await freePort({ PORT_RANGE: process.env.PORT_RANGE });
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME,
    ...(process.env.PLAYWRIGHT_BROWSERS_PATH ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH } : {}),
    RUN_DIR: dir, LLM_PROVIDER: 'mock', TURING_CLOUD_SYNC: '0', HOST: '127.0.0.1',
    PORT: String(port), VITE_PORT: String(snapshot.address().port),
  };
  child = spawn(process.execPath, ['server/index.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`后端启动超时：${output}`)), 15000);
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('图灵后端已启动')) { clearTimeout(timer); resolve(); }
    });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`后端提前退出 ${code}：${output}`)); });
  });
  const post = async (path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    return { status: res.status, body: await res.json() };
  };
  const created = await post('/api/session/new', { title: '模块归属 HTTP 测试', test: true });
  assert.equal(created.status, 200);
  const sessionPath = join(dir, 'sessions', `${created.body.sessionId}.json`);
  const before = await readFile(sessionPath, 'utf8');
  assert.equal(JSON.parse(before).test, true);
  const ops = target => [
    { op: 'add', diagram: { id: 'module', title: '模块图', kind: 'module' } },
    { op: 'add', diagram: { id: 'flow', title: '链路图', kind: 'detail' } },
    { op: 'add', node: { id: 'src', label: '链路', diagram: 'flow', module: target, takeaway: '先处理输入' } },
    { op: 'add', node: { id: 'dst', label: '模块', diagram: 'module' } },
    { op: 'add', group: { id: 'group', label: '进程', diagram: 'module', children: ['dst'], takeaway: '负责调度' } },
    { op: 'add', edge: { id: 'loop', from: 'dst', to: 'dst', diagram: 'module', takeaway: '结果发回',
      seq: { n: 2, dir: '回程', label: '结果返回' } } },
  ];
  const bad = await post('/api/session/push', { narration: { title: '非法', text: '' }, ops: ops('missing') });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /module.*missing/);
  assert.equal(await readFile(sessionPath, 'utf8'), before, '非法 push 不能写入会话');
  const overviewFrame={id:'overview',title:'模块归属',text:'模块保存常驻对象。',focus:['dst'],anchor:'dst'};
  const pointFrame={id:'point',title:'链路输入',text:'输入进入链路节点。',focus:['src'],anchor:'src'};
  const good = await post('/api/session/push', { demo: [], frames:[overviewFrame], narration: { title: '合法', text: '', analysis: '第一步分析', gist: '本章概览', points: [
    { id: 'p1', title: '处理', text: '', focus: ['src'], frames:[pointFrame], gist: '处理输入', demo: [{ edge: 'loop', reverse: true, direction: 'outbound' }] },
  ] }, ops: ops('dst') });
  assert.equal(good.status, 200);
  assert.equal(good.body.ok, true);
  assert.equal(good.body.lesson.nodes.find(node => node.id === 'src')?.module, 'dst');
  const saved = JSON.parse(await readFile(sessionPath, 'utf8'));
  assert.equal(saved.test, true);
  assert.deepEqual(saved.lesson.steps[0].demo, []);
  assert.deepEqual(good.body.lesson.steps[0].frames,[overviewFrame]);
  assert.deepEqual(saved.lesson.steps[0].frames,[overviewFrame]);
  assert.deepEqual(saved.lesson.steps[0].points[0].frames,[pointFrame]);
  assert.deepEqual(saved.lesson.steps[0].points[0].demo, [{ edge: 'loop', reverse: true, direction: 'outbound' }]);
  assert.equal(saved.lesson.nodes.find(node => node.id === 'src')?.module, 'dst');
  assert.equal(saved.lesson.steps.length, 1);
  assert.equal(good.body.lesson.steps[0].analysis, '第一步分析', 'HTTP push 返回步骤分析');
  assert.equal(saved.lesson.steps[0].analysis, '第一步分析', 'HTTP push 保存步骤分析');
  assert.equal(saved.lesson.steps[0].gist, '本章概览');
  assert.equal(saved.lesson.steps[0].points[0].gist, '处理输入');
  assert.equal(saved.lesson.nodes.find(node => node.id === 'src').takeaway, '先处理输入');
  assert.equal(saved.lesson.groups.find(group => group.id === 'group').takeaway, '负责调度');
  assert.equal(saved.lesson.edges.find(edge => edge.id === 'loop').takeaway, '结果发回');
  assert.deepEqual(good.body.lesson.edges.find(edge => edge.id === 'loop').seq, { n: 2, dir: '回程', label: '结果返回' });
  assert.deepEqual(saved.lesson.edges.find(edge => edge.id === 'loop').seq, { n: 2, dir: '回程', label: '结果返回' }, 'HTTP push 写入后端磁盘');
  const afterGood = await readFile(sessionPath, 'utf8');
  for (const invalid of [
    {narration:{title:'空分镜',text:''},frames:[]},
    {narration:{title:'非法分镜对象',text:''},frames:[{...overviewFrame,focus:['missing'],anchor:'missing'}]},
    {narration:{title:'跨图分镜',text:''},frames:[{...overviewFrame,focus:['src','dst']}]},
    { narration: { title: '过长章节', text: '', gist: '字'.repeat(21) } },
    { narration: { title: '过长子点', text: '', points: [{ id: 'p', title: '点', gist: '字'.repeat(21) }] } },
    { narration: { title: '过长结论', text: '' }, ops: [{ op: 'update', id: 'src', patch: { takeaway: '字'.repeat(13) } }] },
    { narration: { title: '非法交接方向', text: '' }, ops: [{ op: 'update', id: 'loop', patch: { seq: { n: 2, dir: 'return', label: '结果' } } }] },
    { narration: { title: '非法交接编号', text: '' }, ops: [{ op: 'update', id: 'loop', patch: { seq: { n: 0, dir: '回程', label: '结果' } } }] },
    { narration: { title: '非法节点编号', text: '' }, ops: [{ op: 'update', id: 'src', patch: { seq: { n: 1, dir: '去程', label: '请求' } } }] },
  ]) {
    const response = await post('/api/session/push', invalid);
    assert.equal(response.status, 400, '超长笔记必须被拒绝');
    assert.equal(await readFile(sessionPath, 'utf8'), afterGood, '无效笔记不能写入会话');
  }
  const beforeMore = await readFile(sessionPath, 'utf8');
  for (const more of [123, '[不存在](node:missing)']) {
    const badMore = await post('/api/session/push', { narration: { title: '坏补充', text: '', points: [{ id: 'p', title: '点', text: '正文', more }] }, ops: [] });
    assert.equal(badMore.status, 400);
    assert.match(badMore.body.error, /more/);
    assert.equal(await readFile(sessionPath, 'utf8'), beforeMore, '非法 more 不能写入会话');
  }
  const goodMore = await post('/api/session/push', { narration: { title: '补充', text: '', analysis: '追加步骤分析', gist: '本步要点', points: [{ id: 'p', title: '点', text: '正文', more: '**说明** [目标](node:dst)', gist: '子点要点' }] }, ops: [] });
  assert.equal(goodMore.status, 200);
  assert.equal(goodMore.body.lesson.steps[1].points[0].more, '**说明** [目标](node:dst)');
  assert.equal(JSON.parse(await readFile(sessionPath, 'utf8')).lesson.steps[1].points[0].more, '**说明** [目标](node:dst)');
  const savedStep = JSON.parse(await readFile(sessionPath, 'utf8')).lesson.steps[1];
  assert.equal(goodMore.body.lesson.steps[1].analysis, '追加步骤分析');
  assert.equal(savedStep.analysis, '追加步骤分析', 'HTTP 追加步骤的分析写入磁盘');
  assert.equal(savedStep.gist, '本步要点', 'push 的 narration.gist 应写入会话');
  assert.equal(savedStep.points[0].gist, '子点要点', 'push 的 points[].gist 应写入会话');
  const current = await (await fetch(`http://127.0.0.1:${port}/api/session/current`)).json();
  assert.equal(current.lesson.steps[0].analysis, '第一步分析', '追加后读取仍保留已有步骤分析');
  assert.equal(current.lesson.steps[1].analysis, '追加步骤分析', '当前会话返回追加步骤的分析');
  assert.equal(current.lesson.steps[1].gist, '本步要点', '/api/session/current 应返回 steps[].gist');
  assert.equal(current.lesson.steps[1].points[0].gist, '子点要点', '/api/session/current 应返回 points[].gist');
  const override = await post('/api/session/push', { gist: '顶层要点', narration: { title: '要点优先级', text: '', gist: '内层要点' } });
  assert.equal(override.status, 200);
  assert.equal(override.body.lesson.steps.at(-1).gist, '顶层要点', '顶层要点优先于讲解内的要点');
  const clear = await post('/api/session/push', { gist: null, narration: { title: '清除要点', text: '', gist: '字'.repeat(21) } });
  assert.equal(clear.status, 200);
  assert.equal(clear.body.lesson.steps.at(-1).gist, undefined, '顶层 null 明确清除要点，不回退到内层');
  const stable = await readFile(sessionPath, 'utf8');
  for (const [field, update] of [
    ['code', { op: 'update', id: 'src', patch: { code: ['ok', 8] } }],
    ['src', { op: 'update', id: 'src', patch: { src: '../outside.py:2' } }],
    ['refs', { op: 'update', id: 'src', patch: { refs: [{ code: 'send', side: '其他' }] } }],
    ['sourceRepo', { op: 'set', lesson: { sourceRepo: { owner: 'x', repo: 'r', commit: 'main' } } }],
    ['sourceRepo', { op: 'set', lesson: { sourceRepo: { owner: 'bad--owner', repo: 'r', commit: 'a1b2c3d' } } }],
  ]) {
    const rejected = await post('/api/session/push', { narration: { title: '非法源码字段', text: '' }, ops: [update] });
    assert.equal(rejected.status, 400, field);
    assert.match(rejected.body.error, new RegExp(field));
    assert.equal(await readFile(sessionPath, 'utf8'), stable, `非法 ${field} 不能写入会话`);
  }
  for (const [field, invalid, valid] of [
    ['code', ['ok', 8], 'valid'],
    ['src', '../outside.py:2', 'workshop/core.py:2'],
    ['refs', [{ code: 'send', side: '其他' }], [{ code: 'send', side: '发送' }]],
  ]) {
    for (const ops of [
      [{ op: 'update', id: 'src', patch: { [field]: invalid } }, { op: 'update', id: 'src', patch: { [field]: valid } }],
      [{ op: 'add', node: { id: 'temporary', label: '临时节点', diagram: 'flow', [field]: invalid } }, { op: 'remove', id: 'temporary' }],
    ]) {
      const rejected = await post('/api/session/push', { narration: { title: '非法源码字段后再更改', text: '' }, ops });
      assert.equal(rejected.status, 400, `非法 ${field} 不应被后续操作掩盖`);
      assert.match(rejected.body.error, new RegExp(field));
      assert.equal(await readFile(sessionPath, 'utf8'), stable, `非法 ${field} 的整步不能写入会话`);
    }
  }
  const source = await post('/api/session/push', { narration: { title: '源码位置', text: '' }, ops: [
    { op: 'set', lesson: { sourceRepo: { owner: 'example-org', repo: 'workshop', commit: 'a1b2c3d' } } },
    { op: 'update', id: 'src', patch: { code: ['WorkshopDesk', 'step'], src: 'examples/workshop/desk.ts:12' } },
  ] });
  assert.equal(source.status, 200);
  assert.deepEqual(source.body.lesson.nodes.find(node => node.id === 'src')?.code, ['WorkshopDesk', 'step']);
  assert.equal(source.body.lesson.nodes.find(node => node.id === 'src')?.src, 'examples/workshop/desk.ts:12');
  assert.equal(JSON.parse(await readFile(sessionPath, 'utf8')).test, true);
  const glossary = JSON.parse(await readFile(new URL('./fixtures/glossary.json', import.meta.url), 'utf8')).glossary;
  const goodTerm = await post('/api/session/push', { narration: { title: '术语', text: '[spawn](term:spawn)' }, glossary });
  assert.equal(goodTerm.status, 200);
  assert.deepEqual(goodTerm.body.lesson.glossary, glossary);
  const beforeBadTerms = await readFile(sessionPath, 'utf8');
  for (const [payload, pattern] of [
    [{ narration: { title: '坏引用', text: '[不存在](term:missing)' } }, /missing/],
    [{ narration: { title: '坏子点', text: '', points: [{ id: 'p', title: '子点', text: '[不存在](term:missing_point)' }] } }, /missing_point/],
    [{ narration: { title: '坏补充术语', text: '', points: [{ id: 'p', title: '子点', text: '正文', more: '[不存在](term:missing_more)' }] } }, /missing_more/],
    [{ narration: { title: '坏术语表', text: '' }, glossary: { Bad: glossary.spawn } }, /Bad/],
    [{ narration: { title: '坏术语解释', text: '' }, glossary: { ...glossary, spawn: { ...glossary.spawn, md: '[不存在](term:missing_nested)' } } }, /missing_nested/],
    [{ narration: { title: '删除被引用的术语', text: '' }, glossary: {} }, /spawn/],
  ]) {
    const result = await post('/api/session/push', payload);
    assert.equal(result.status, 400);
    assert.match(result.body.error, pattern);
    assert.equal(await readFile(sessionPath, 'utf8'), beforeBadTerms, '非法术语 push 不能写入会话');
  }
  console.log('test-push-validate OK：合法笔记、module、more、源码和术语保存，非法字段不写盘');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit').catch(() => {});
    try { process.kill(-child.pid, 'SIGINT'); } catch { /* already exited */ }
    let timer;
    await Promise.race([exited, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      await exited;
    }
  }
  await new Promise(resolve => snapshot.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
}
