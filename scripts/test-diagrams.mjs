// node scripts/test-diagrams.mjs：临时 RUN_DIR、进程内调用真实 push 路由；不监听端口、不访问用户服务。
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { validateLesson, applyOps, checkDiagrams, lessonDiagrams, elementDiagrams, stepDiagram, diagramLesson } from '../src/lib/lesson.mjs';
import { findRefs, hitTest } from '../src/lib/canvasPick.ts';
import { layoutKey } from '../src/lib/groupLayoutCore.ts';
import { splitLesson } from './split-diagrams.mjs';

const run = promisify(execFile), app = fileURLToPath(new URL('..', import.meta.url));
async function hasFixture(path) {
  try { await access(path); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
async function bundle(root, file, old = false) {
  const { rolldown } = await import('rolldown');
  const b = await rolldown({ input: 'diagram-test-entry', platform: 'browser',
    onwarn(w, warn) { if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w); },
    plugins: [{ name: 'diagram-test',
      resolveId(source, importer) {
        if (source === 'diagram-test-entry') return source;
        if ((source.endsWith('?url') || source.endsWith('?worker'))) return '\0url-stub'; // Vite 资源导入；Node 走 elk.bundled，用不到

        // 旧渲染器沿用新布局，比较时只允许视觉改动，避免旧布局方向影响结果。
        if (old && importer === join(root, 'src/lib/toSkeleton.ts')) {
          const current = { './layout': 'layout.ts', './groupLayout': 'groupLayout.ts', './routeFix.ts': 'routeFix.ts' }[source];
          if (current) return join(app, 'src/lib', current);
        }

        // 快照没有 node_modules；使用 app 中同一套依赖。
        if (!source.startsWith('.') && !source.startsWith('/')) return this.resolve(source, join(app, 'src/main.tsx'), { skipSelf: true });
      },
      load(id) {
        if (id === '\0url-stub') return "export default ''";
        if (id.endsWith('.css')) return '';
        if (id === 'diagram-test-entry') return `export * from ${JSON.stringify(join(root, 'src/lib/toSkeleton.ts'))};\nexport * from ${JSON.stringify(join(app, 'src/lib/groupLayout.ts'))};\n${old ? '' : `export * from ${JSON.stringify(join(root, 'src/lib/player.ts'))};`}`;
      },
    }],
  });
  try { await b.write({ file, format: 'esm', codeSplitting: false }); } finally { await b.close(); }
}
function browserMocks() {
  // 只固定非确定性源；元素所有字段（含 id/seed/updated）仍逐字节比较。
  Date.now = () => 1700000000000;
  let seed = 12345;
  Math.random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues(a) { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } } });
  globalThis.devicePixelRatio = 1; globalThis.Element = class {}; globalThis.Image = class {};
  globalThis.FontFace = class { status = 'loaded'; load() { return Promise.resolve(this); } };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { origin: 'http://localhost', href: 'http://localhost' }, navigator: globalThis.navigator, devicePixelRatio: 1, addEventListener() {},
  });
  const ctx = { measureText(t) { return { width: Array.from(t).length * 16, actualBoundingBoxAscent: 16, actualBoundingBoxDescent: 4 }; }, canvas: {}, font: '' };
  globalThis.document = { documentElement: { style: {} }, createElement() { return { style: {}, getContext() { return ctx; }, setAttribute() {}, appendChild() {}, remove() {} }; }, addEventListener() {}, querySelector() { return null; } };
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};
}
// 独立进程保证第三方库的随机状态一致，不删任何输出字段来伪装兼容。
if (process.argv[2] === '--render') {
  browserMocks();
  // 旧渲染器兼容对比时退回数据原有线型；常规单图比较使用语义线型。
  if (process.argv[7] === 'raw') globalThis.__dlRawLines = true;
  const lib = await import(pathToFileURL(process.argv[3]).href);
  const data = JSON.parse(await readFile(process.argv[4], 'utf8'));
  const lesson = validateLesson(data.lesson ?? data);
  if (process.argv[6] === 'empty') lesson.diagrams = [];
  if (process.argv[6] === 'explicit') lesson.diagrams = [{ id: 'main', title: '图' }];
  await lib.prepareLayout(lesson);
  await writeFile(process.argv[5], JSON.stringify(lib.toSkeleton(lesson)));
} else {
  const temp = await mkdtemp(join(tmpdir(), 'dl-diagrams-'));
  process.env.RUN_DIR = temp; process.env.LLM_PROVIDER = 'mock'; process.env.TURING_CLOUD_SYNC = '0';
  const { createSession, pushStep, getCurrentSession } = await import('../server/session.mjs');
  const { server } = await import('../server/index.mjs');
  try {
    const empty = { title: 't', nodes: [], edges: [], steps: [] };
    assert.deepEqual(lessonDiagrams(empty), [{ id: 'main', title: '图' }]);
    assert.equal(validateLesson(empty).diagrams, undefined);
    const defs = [{ id: 'module', title: '模块图', kind: 'module' }, { id: 'flow', title: '链路图', kind: 'detail' }];
    let l = applyOps(empty, defs.map(diagram => ({ op: 'add', diagram })));
    assert.deepEqual(l.diagrams, defs);
    for (const diagram of [{ id: 'bad.id', title: '坏' }, { id: 'x'.repeat(33), title: '长' }, { id: 'z', title: '' }, { id: 'z', title: '字'.repeat(41) }, { id: 'z', title: 'z', kind: 'bad' }, defs[0]]) assert.throws(() => applyOps(l, [{ op: 'add', diagram }]));
    assert.throws(() => validateLesson({ ...empty, diagrams: Array.from({ length: 13 }, (_, i) => ({ id: `d${i}`, title: '图' })) }), /最多 12/);
    l = applyOps(l, [{ op: 'update', diagram: 'flow', patch: { title: '请求链路', kind: 'module' } }]);
    assert.equal(l.diagrams[1].title, '请求链路'); assert.equal(l.diagrams[1].kind, 'module');
    for (const op of [
      { op: 'update', diagram: 'ghost', patch: { title: 'x' } }, { op: 'update', diagram: 'flow', patch: { id: 'x' } },
      { op: 'update', diagram: 'flow', id: 'a', patch: {} }, { op: 'update', diagram: 'flow', patch: { title: '' } },
      { op: 'remove', diagram: 'ghost' }, { op: 'move', ids: ['ghost'], diagram: 'flow' }, { op: 'move', ids: [], diagram: 'flow' },
    ]) assert.throws(() => applyOps(l, [op]));
    assert.equal(applyOps(l, [{ op: 'remove', diagram: 'flow' }]).diagrams.length, 1);
    l = validateLesson({ ...l, nodes: [{ id: 'a', label: 'A', step: 1 }, { id: 'b', label: 'B', step: 1 }, { id: 'c', label: 'C', diagram: 'flow', step: 2 }],
      groups: [{ id: 'inner', children: ['a', 'b'], step: 1 }, { id: 'outer', children: ['inner'], step: 1 }], edges: [{ id: 'ab', from: 'a', to: 'b', step: 1 }],
      steps: [{ id: 1, title: '模块', focus: ['outer'], points: [{ id: 'p', title: '链路位置', focus: ['c'] }] }, { id: 2, title: '链路' }] });
    assert.equal(elementDiagrams(l).get('outer'), 'module');
    assert.equal(elementDiagrams(l).get('ab'), 'module');
    assert.throws(() => applyOps(l, [{ op: 'remove', diagram: 'module' }]), /仍有元素：a, b, inner, outer, ab/);
    assert.throws(() => applyOps(l, [{ op: 'move', ids: ['a'], diagram: 'flow' }]), /跨图边：ab/);
    assert.throws(() => applyOps(l, [{ op: 'move', ids: ['a', 'b'], diagram: 'flow' }]), /组 inner.*必须同图/);
    assert.throws(() => applyOps(l, [{ op: 'move', ids: ['outer'], diagram: 'ghost' }]), /ghost/);
    assert.throws(() => applyOps(l, [{ op: 'move', ids: ['ab'], diagram: 'flow' }]), /节点\/组不存在/);
    const moved = applyOps(l, [{ op: 'move', ids: ['outer'], diagram: 'flow' }]);
    assert.ok([...elementDiagrams(moved).values()].every(d => d === 'flow'));
    assert.equal(moved.edges[0].diagram, 'flow'); assert.equal(l.nodes[0].diagram, undefined, '失败和成功操作都不改输入');
    const removed = applyOps(moved, [{ op: 'remove', diagram: 'module' }]); assert.equal(removed.diagrams[0].id, 'flow');
    assert.equal(applyOps(l, [{ op: 'update', id: 'a', patch: { label: '改名' } }]).nodes[0].label, '改名');
    assert.equal(stepDiagram(l, l.steps[0]), 'module');
    assert.equal(stepDiagram(l, l.steps[0], l.steps[0].points[0]), 'flow');
    assert.equal(stepDiagram(l, { id: 2, focus: [] }), 'flow');
    assert.equal(stepDiagram(l, { id: 99, focus: [] }), 'module');
    assert.equal(stepDiagram(l, { id: 1, focus: ['unknown', 'c', 'a'] }), 'flow');
    assert.equal(stepDiagram(l, { id: 1, diagram: 'flow', focus: ['a'] }), 'flow');
    assert.equal(stepDiagram(l, l.steps[0], { diagram: 'module', focus: ['c'] }), 'module');
    assert.equal(stepDiagram(l, { id: 2 }, { focus: [] }), 'flow');
    assert.equal(findRefs(l, 'c')[0].diagram, 'flow');
    assert.equal(diagramLesson(l, 'flow').nodes.length, 1);
    assert.throws(() => checkDiagrams({ ...l, edges: [{ id: 'cross', from: 'a', to: 'c' }] }), /跨图边.*cross/);
    assert.throws(() => checkDiagrams({ ...l, edges: [{ id: 'wrong', from: 'a', to: 'b', diagram: 'flow' }] }), /端点不一致.*wrong/);
    const legends = applyOps(l, [{ op: 'set', lesson: { legend: [{ style: 'solid', label: '通用' }, { style: 'dashed', label: '链路', diagram: 'flow' }] } }]);
    assert.equal(diagramLesson(legends, 'module').legend.length, 1); assert.equal(diagramLesson(legends, 'flow').legend.length, 2);
    assert.throws(() => applyOps(l, [{ op: 'set', lesson: { legend: [{ label: '错', diagram: 'ghost' }] } }]), /legend\[0\].*ghost/);
    const warnings = [], warn = console.warn;
    try {
      console.warn = (...v) => warnings.push(v.join(' '));
      const disk = validateLesson({ ...empty, nodes: [{ id: 'n', diagram: 'ghost' }], steps: [{ id: 1, diagram: 'no', points: [{ id: 'p', title: '点', diagram: 'bad' }] }] });
      assert.equal(disk.nodes[0].diagram, 'main'); assert.equal(disk.steps[0].diagram, 'main'); assert.equal(disk.steps[0].points[0].diagram, 'main');
    } finally { console.warn = warn; }
    assert.equal(warnings.length, 3);
    assert.throws(() => applyOps({ ...empty, nodes: [{ id: 'raw', diagram: 'ghost' }] }, []), /节点 raw.*ghost/, '严格操作也检查未清洗的输入');
    console.log('通过：diagram schema、默认归属、stepDiagram、legend、add/update/remove/move 成功/失败与原子性');

    await createSession('图表测试', { test: true });
    const addedDirections = await pushStep({ narration: { title: '第一步', text: '' }, ops: [
      ...defs.map(diagram => ({ op: 'add', diagram: diagram.id === 'flow' ? { ...diagram, direction: 'LR' } : diagram })),
      ...l.nodes.map(node => ({ op: 'add', node })),
      { op: 'add', group: { id: 'push_group', children: ['a'], direction: 'BT' } },
    ] });
    assert.equal(addedDirections.lesson.diagrams.find(d => d.id === 'flow').direction, 'LR');
    assert.equal(addedDirections.lesson.groups.find(g => g.id === 'push_group').direction, 'BT');
    assert.equal(addedDirections.appliedOps.find(op => op.group)?.group.direction, 'BT');
    assert.equal((await getCurrentSession()).test, true);
    const requestPush = (body) => new Promise(ok => {
      const req = Readable.from([JSON.stringify(body)]); req.method = 'POST'; req.url = '/api/session/push';
      const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(body) { ok({ status: this.status, body: JSON.parse(body) }); } };
      server.emit('request', req, res);
    });
    const before = JSON.stringify(await getCurrentSession());
    const rejected = [
      [{ ops: [{ op: 'add', node: { id: 'bad', diagram: 'ghost' } }] }, /节点 bad.*ghost/],
      [{ ops: [{ op: 'add', group: { id: 'bad', children: [], diagram: 'ghost' } }] }, /组 bad.*ghost/],
      [{ ops: [{ op: 'add', edge: { id: 'bad', from: 'a', to: 'b', diagram: 'ghost' } }] }, /边 bad.*ghost/],
      [{ ops: [{ op: 'add', node: { id: 'mixed' }, diagram: { id: 'z', title: '图' } }] }, /add 必须包含一个/],
      [{ diagram: 'ghost' }, /第 2 步.*ghost/],
      [{ points: [{ id: 'p', title: '子点', diagram: 'ghost' }] }, /第 2 步子点 1（p）.*ghost/],
      [{ ops: [{ op: 'add', edge: { id: 'cross', from: 'a', to: 'c' } }] }, /跨图边.*cross/],
      [{ ops: [{ op: 'add', edge: { id: 'wrong', from: 'a', to: 'b', diagram: 'flow' } }] }, /端点不一致.*wrong/],
      [{ ops: [{ op: 'update', id: 'a', patch: { diagram: 'ghost' } }] }, /节点 a.*ghost/],
      [{ ops: [{ op: 'remove', diagram: 'module' }] }, /非空.*a, b/],
      [{ ops: [{ op: 'add', edge: { id: 'ab', from: 'a', to: 'b' } }, { op: 'move', ids: ['a'], diagram: 'flow' }] }, /跨图边.*ab/],
      [{ ops: [{ op: 'add', diagram: { id: 'bad_direction', title: '坏图', direction: 'up' } }] }, /diagram bad_direction.*direction.*up/],
      [{ ops: [{ op: 'update', diagram: 'flow', patch: { direction: 'up' } }] }, /diagram flow.*direction.*up/],
      [{ ops: [{ op: 'add', group: { id: 'bad_group', children: [], direction: 'up' } }] }, /分组 bad_group.*direction.*up/],
      [{ ops: [{ op: 'update', id: 'push_group', patch: { direction: 'up' } }] }, /分组 push_group.*direction.*up/],
    ];
    for (const [body, message] of rejected) {
      const res = await requestPush({ narration: { title: '失败不写盘', text: '' }, ...body });
      assert.equal(res.status, 400); assert.match(res.body.error, message);
      assert.equal(JSON.stringify(await getCurrentSession()), before);
    }
    const updatedDirections = await pushStep({ narration: { title: '指定图', text: '', diagram: 'flow', points: [{ id: 'p', title: '位置', diagram: 'module' }] }, ops: [
      { op: 'update', diagram: 'flow', patch: { direction: 'RL' } }, { op: 'update', id: 'push_group', patch: { direction: 'TB' } },
    ] });
    assert.equal(updatedDirections.lesson.diagrams.find(d => d.id === 'flow').direction, 'RL');
    assert.equal(updatedDirections.lesson.groups.find(g => g.id === 'push_group').direction, 'TB');
    const saved = await getCurrentSession();
    assert.equal(saved.lesson.diagrams.find(d => d.id === 'flow').direction, 'RL');
    assert.equal(saved.lesson.groups.find(g => g.id === 'push_group').direction, 'TB');
    const pushed = saved.lesson.steps[1]; assert.equal(pushed.diagram, 'flow'); assert.equal(pushed.points[0].diagram, 'module');
    const local = await new Promise(ok => {
      const req = Readable.from([]); req.method = 'GET'; req.url = '/api/session/current';
      const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(body) { ok({ status: this.status, body: JSON.parse(body) }); } };
      server.emit('request', req, res);
    });
    assert.equal(local.status, 200);
    for (const d of defs) assert.ok(local.body.layouts?.[layoutKey(local.body.lesson, d.id)], '本地接口包含每图布局');
    console.log(`通过：真实 push 操作保留新增/修改的方向；路由 400 × ${rejected.length}，失败不写盘；step/point.diagram 写入`);

    const synthetic = { title: '拆分', nodes: [{ id: 'a', step: 1 }, { id: 'b', step: 2 }, { id: 'c', step: 2 }], edges: [{ id: 'cross', from: 'a', to: 'b', label: '展开' }],
      groups: [{ id: 'outer', step: 1, children: ['inner'] }, { id: 'inner', step: 2, children: ['c'] }],
      steps: [{ id: 1, kind: 'module', title: '模块', focus: ['a', 'b'], narration: '[展开](node:cross)', points: [{ id: 'p', title: '两图', text: '[关系](node:cross,a)', focus: ['a', 'b'] }] }, { id: 2, kind: 'detail', title: '细节' }] };
    const split = splitLesson(synthetic);
    assert.equal(split.lesson.nodes.find(n => n.id === 'c').diagram, 'module', '后代跟顶层组，忽略自身创建步');
    assert.equal(split.dropped.length, 1); assert.equal(split.crossing.length, 2);
    assert.equal(split.lesson.steps[0].narration, '展开'); assert.equal(split.lesson.steps[0].points[0].text, '关系');
    console.log('通过：拆分后代归属、跨图边/链接降级');
    const source = process.env.FIXTURE || '<workdir>/layout-lab/f8b.json';
    const hasSource = await hasFixture(source);
    let splitSession;
    if (hasSource) {
      const originalBytes = await readFile(source);
      const reportDir = join(temp, 'split-run');
      await run(process.execPath, [join(app, 'scripts/split-diagrams.mjs'), source, 'f8b-test'], { env: { ...process.env, RUN_DIR: reportDir } });
      assert.deepEqual(await readdir(reportDir), ['sessions']);
      splitSession = JSON.parse(await readFile(join(reportDir, 'sessions/f8b-test.json'), 'utf8'));
      assert.equal(splitSession.sessionId, 'f8b-test'); checkDiagrams(splitSession.lesson);
      assert.ok(splitSession.lesson.steps.every(s => s.diagram === undefined && (s.points || []).every(p => p.diagram === undefined)));
      assert.deepEqual(await readFile(source), originalBytes);
      console.log('通过：focus 报告、磁盘格式；原副本和 current 指针不变');
    } else console.log(`跳过：f8b 拆分磁盘用例 ${source}（缺少 fixture）`);

    const newFile = join(temp, 'new.mjs');
    await bundle(app, newFile);
    const snapshotInput = hasSource ? source : join(app, 'src/static/turing-self.json');
    const render = async (file, name, mode, raw = false) => {
      const out = join(temp, name);
      await run(process.execPath, [fileURLToPath(import.meta.url), '--render', file, snapshotInput, out, mode || '', raw ? 'raw' : ''], { maxBuffer: 4e6 });
      return readFile(out, 'utf8');
    };
    // 布局默认方向已变；仍需保证旧课程的三种单图写法产生同样的新版场景。
    const baseline = await render(newFile, 'new-default.json');
    for (const mode of ['empty', 'explicit']) {
      const scene = await render(newFile, `new-${mode}.json`, mode);
      assert.equal(scene, baseline, `旧课程 ${mode} 与省略 diagrams 必须逐字节一致`);
    }
    console.log(`通过：${hasSource ? 'f8b' : 'turing-self'} 三种单图写法的新版 toSkeleton 逐字节一致（${Buffer.byteLength(baseline)} bytes）`);


    // 旧渲染器配合当前 ELK 布局，比较新默认方向下的全部场景字段。
    const oldRoot = resolve(process.env.OLD_APP_FIXTURE || '/tmp/app-before-multi');
    if (await hasFixture(join(oldRoot, 'src/lib/toSkeleton.ts'))) {
      const oldFile = join(temp, 'old.mjs');
      await bundle(oldRoot, oldFile, true);
      const oldBaseline = JSON.parse(await render(oldFile, 'old.json', '', true));
      const beforeById = new Map(oldBaseline.map(element => [element.id, element]));
      const fixture = JSON.parse(await readFile(snapshotInput, 'utf8'));
      const fixtureLesson = validateLesson(fixture.lesson ?? fixture);
      const fixtureNodes = new Set(fixtureLesson.nodes.map(node => node.id));
      const flattened = new Set((fixtureLesson.groups ?? []).filter(group => group.children.length === 1 && fixtureNodes.has(group.children[0])).map(group => group.id));
      for (const mode of ['', 'empty', 'explicit']) {
        const current = JSON.parse(await render(newFile, `raw-${mode || 'default'}.json`, mode, true));
        for (const element of current) {
          const old = beforeById.get(element.id);
          if (!old || !element.customData) continue;
          // 仅允许组外观和拍平组标题字号改变；位置与其他字段逐一比较。
          if (element.customData.dlGroup) {
            for (const key of ['strokeColor', 'strokeWidth', 'strokeStyle', 'backgroundColor']) element[key] = old[key];
            element.customData.dlStyle = old.customData?.dlStyle;
            delete element.customData.dlInterior; delete element.customData.dlFlattened; delete element.customData.dlGroupColor;
          }
          if (element.type === 'text' && flattened.has(element.customData.dlOwner)) {
            for (const key of ['fontSize', 'width', 'height', 'baseline']) {
              if (key in old) element[key] = old[key]; else delete element[key];
            }
          }
          // 忽略为渲染和生命线归属新增的元数据。
          if (old.customData?.dlStyle === undefined) delete element.customData.dlStyle;
          if (old.customData?.dlOwner === undefined && element.type === 'line'
            && element.id.startsWith(`${element.customData.dlOwner}_lifeline`)) delete element.customData.dlOwner;
        }
        assert.deepEqual(current, oldBaseline, `旧课程 ${mode || '省略 diagrams'} 除分组外观外应保持一致`);
      }
      console.log('通过：旧渲染器使用新布局后，除分组外观外场景逐字段一致（省略/空/显式单图）');
    } else console.log(`跳过：旧渲染器场景比较 ${oldRoot}（缺少 fixture）`);

    browserMocks();
    const lib = await import(pathToFileURL(newFile).href);
    // 普通点击由只读画布处理为平移；长按菜单或外部状态写入仍可能带来选择。
    {
      let listener;
      const api = {
        state: { viewModeEnabled: true, selectedElementIds: { initial: true }, selectedGroupIds: {}, editingGroupId: 'g', selectedLinearElement: {} },
        updates: [],
        getAppState() { return this.state; },
        onChange(fn) { listener = fn; return () => { listener = undefined; }; },
        updateScene(change) { this.updates.push(change); Object.assign(this.state, change.appState); listener?.([], this.state, {}); },
      };
      const stop = lib.watchReadOnlySelection(api);
      assert.deepEqual(api.state.selectedElementIds, {});
      assert.equal(api.state.editingGroupId, null); assert.equal(api.state.selectedLinearElement, null);
      assert.equal(api.updates[0].captureUpdate, 'NEVER');
      api.state.selectedElementIds = { pressed: true };
      listener([], api.state, {});
      assert.deepEqual(api.state.selectedElementIds, {}, '长按或外部写入的选中状态应清掉');
      api.state.selectedGroupIds = { group: true };
      listener([], api.state, {});
      assert.deepEqual(api.state.selectedGroupIds, {}, '组选择也应清掉');
      api.state.editingGroupId = 'editing-only';
      listener([], api.state, {});
      assert.equal(api.state.editingGroupId, null, '只有组编辑状态时也要清掉，避免虚线组框');
      api.state.selectedLinearElement = { elementId: 'linear-only' };
      listener([], api.state, {});
      assert.equal(api.state.selectedLinearElement, null, '只有线性元素编辑状态时也要清掉');
      const updates = api.updates.length;
      api.state.viewModeEnabled = false; api.state.selectedElementIds = { editable: true };
      listener([], api.state, {});
      assert.equal(api.updates.length, updates, '非只读模式不清选择');
      stop(); assert.equal(listener, undefined);
    }
    console.log('通过：只读选中状态清理及取消监听');
    const styled = validateLesson({ ...empty, title: '渲染线型',
      nodes: [{ id: 'line-a', label: 'A' }, { id: 'line-b', label: 'B' }, { id: 'line-c', label: 'C' }],
      edges: [
        { id: 'gray-edge', from: 'line-a', to: 'line-b', style: 'dashed', color: 'gray' },
        { id: 'red-edge', from: 'line-b', to: 'line-c', style: 'dashed', color: 'red' },
      ],
      groups: [{ id: 'thread-group', children: ['line-a'], style: 'dashed', color: 'violet' }],
    });
    await lib.prepareLayout(styled);
    const layoutBefore = lib.cachedLayout(styled), layoutKeyBefore = lib.layoutKey(styled);
    const semanticScene = lib.diagramElements(styled, 'main');
    const el = (scene, id) => scene.find(item => item.id === id);
    assert.equal(el(semanticScene, 'gray-edge').strokeStyle, 'solid');
    // 11-11：连线默认全部实线；跨进程语义只留在 dlSemanticStyle 给演示动画。
    assert.equal(el(semanticScene, 'red-edge').strokeStyle, 'solid');
    assert.equal(el(semanticScene, 'red-edge').customData.dlSemanticStyle, 'dashed');
    assert.equal(el(semanticScene, 'gray-edge').customData.dlSemanticStyle, 'solid');
    assert.equal(el(semanticScene, 'thread-group').strokeStyle, 'solid');
    assert.equal(el(semanticScene, 'thread-group').strokeWidth, 1);
    assert.equal(el(semanticScene, 'thread-group').strokeColor, 'transparent');
    assert.equal(el(semanticScene, 'thread-group').backgroundColor, 'transparent');
    assert.equal(el(semanticScene, 'thread-group').customData.dlStyle, 'solid');
    assert.equal(el(semanticScene, 'gray-edge').customData.dlStyle, 'solid');
    try {
      globalThis.__dlRawLines = true;
      const rawScene = lib.diagramElements(styled, 'main');
      assert.notStrictEqual(rawScene, semanticScene, '切换线型时不能误用旧的绘制场景');
      assert.equal(el(rawScene, 'gray-edge').strokeStyle, 'dashed');
      assert.equal(el(rawScene, 'thread-group').strokeStyle, 'solid');
      assert.equal(el(rawScene, 'thread-group').strokeColor, 'transparent');
      assert.equal(el(rawScene, 'thread-group').backgroundColor, 'transparent');
      assert.equal(el(rawScene, 'thread-group').customData.dlStyle, 'solid');
      assert.equal(el(rawScene, 'gray-edge').customData.dlStyle, 'dashed');
      assert.equal(lib.layoutKey(styled), layoutKeyBefore);
      assert.strictEqual(lib.cachedLayout(styled), layoutBefore, '切换线型不能影响 ELK 缓存');
      // Excalidraw 为节点文字随机生成 ID；按容器比对文字位置。
      const geometry = scene => scene.map(({ id, type, x, y, width, height, points, containerId }) =>
        ({ id: containerId ? `${containerId}:text` : id, type, x, y, width, height, points }));
      assert.deepEqual(geometry(rawScene), geometry(semanticScene), '切换线型不能改变几何布局');
    } finally { delete globalThis.__dlRawLines; }
    assert.strictEqual(lib.diagramElements(styled, 'main'), semanticScene, '切回语义线型复用对应场景');
    console.log('通过：实际画布线型、原始样式开关、ELK 缓存和几何布局不变');
    // 显式 TB 与继承 TB 的课程方向相同，但旧的 rootDirection=right 下
    // 根布局不同。检查单图、多图和混排场景更新，且不修改原课程。
    const checkDirectionScene = async (implicit, diagramId, aId, bId) => {
      const source = JSON.stringify(implicit);
      const explicit = applyOps(implicit, [{ op: 'update', diagram: diagramId, patch: { direction: 'TB' } }]);
      const updated = JSON.stringify(explicit), sub = diagramLesson(explicit, diagramId);
      assert.equal(sub.rootDirection, 'down', '单图切片暴露有效根方向');
      assert.strictEqual(diagramLesson(sub, diagramId), sub, '重复切片不改变结果');
      assert.equal(JSON.stringify(implicit), source, '切片和更新不修改输入课程');
      assert.equal(JSON.stringify(explicit), updated, '切片不修改更新后的课程');
      assert.equal(explicit.rootDirection, 'right', '课程数据保留显式 rootDirection');
      assert.deepEqual(await lib.computeGroupLayout(sub), await lib.computeGroupLayout({ ...sub, rootDirection: 'right' }),
        '有效根方向只影响缓存标识，显式图方向的实际几何不变');
      await lib.prepareDiagramScene(implicit, diagramId);
      const before = lib.diagramElements(implicit, diagramId);
      const oldA = before.find(e => e.id === aId), oldB = before.find(e => e.id === bId);
      assert.ok(oldA.x + oldA.width <= oldB.x, '未指定图方向时保留旧课横排');
      await lib.prepareDiagramScene(explicit, diagramId);
      const after = lib.diagramElements(explicit, diagramId);
      const newA = after.find(e => e.id === aId), newB = after.find(e => e.id === bId);
      assert.notStrictEqual(after, before, '图方向变化后不复用旧场景');
      assert.ok(newA.y + newA.height <= newB.y, '显式 TB 后节点纵排');
      assert.strictEqual(lib.diagramElements(implicit, diagramId), before, '切回旧版本时旧场景仍可用');
      return explicit;
    };
    const implicitDirection = validateLesson({ title: '无组图方向缓存', direction: 'TB', rootDirection: 'right',
      diagrams: [{ id: 'cache_direction', title: '图' }],
      nodes: [{ id: 'cache_a', label: 'A', step: 1 }, { id: 'cache_b', label: 'B', step: 2 }],
      edges: [{ id: 'cache_ab', from: 'cache_a', to: 'cache_b', step: 2 }], steps: [] });
    await checkDirectionScene(implicitDirection, 'cache_direction', 'cache_a', 'cache_b');
    const mixedDirection = validateLesson({ title: '单组和游离节点', direction: 'TB', rootDirection: 'right',
      diagrams: [{ id: 'cache_mixed', title: '图' }],
      nodes: [{ id: 'mixed_a', label: 'A', step: 1 }, { id: 'mixed_b', label: 'B', step: 2 }],
      groups: [{ id: 'mixed_outer', children: ['mixed_inner'], step: 2 }, { id: 'mixed_inner', children: ['mixed_b'], step: 2 }],
      edges: [{ id: 'mixed_ab', from: 'mixed_a', to: 'mixed_b', step: 2 }], steps: [] });
    await checkDirectionScene(mixedDirection, 'cache_mixed', 'mixed_a', 'mixed_b');
    for (const direction of ['TB', 'LR', 'BT', 'RL']) {
      const explicit = applyOps(mixedDirection, [{ op: 'update', diagram: 'cache_mixed', patch: { direction } }]);
      const sub = diagramLesson(explicit, 'cache_mixed');
      assert.equal(sub.rootDirection, 'down');
      assert.deepEqual(await lib.computeGroupLayout(sub), await lib.computeGroupLayout({ ...sub, rootDirection: 'right' }),
        `单组混排的 ${direction} 几何保持不变`);
    }
    const multipleDirections = validateLesson({ title: '多图方向缓存', direction: 'TB', rootDirection: 'right',
      diagrams: [{ id: 'cache_multi', title: '图一' }, { id: 'cache_other', title: '图二' }],
      nodes: [{ id: 'multi_a', label: 'A', diagram: 'cache_multi', step: 1 }, { id: 'multi_b', label: 'B', diagram: 'cache_multi', step: 2 },
        { id: 'other_a', label: '其他图', diagram: 'cache_other', step: 1 }],
      groups: [{ id: 'multi_box', children: ['multi_b'], diagram: 'cache_multi', step: 2 },
        { id: 'other_box', children: ['other_a'], diagram: 'cache_other', step: 1 }],
      edges: [{ id: 'multi_ab', from: 'multi_a', to: 'multi_b', step: 2 }], steps: [] });
    const updatedMultiple = await checkDirectionScene(multipleDirections, 'cache_multi', 'multi_a', 'multi_b');
    assert.equal(diagramLesson(updatedMultiple, 'cache_other').rootDirection, 'right', '其他图保留原根方向');
    const twoRoots = validateLesson({ title: '两个顶层组', direction: 'TB', rootDirection: 'right',
      diagrams: [{ id: 'two_roots', title: '图', direction: 'TB' }],
      nodes: [{ id: 'root_a', label: 'A', step: 1 }, { id: 'root_b', label: 'B', step: 2 }],
      groups: [{ id: 'root_box_a', children: ['root_a'], step: 1 }, { id: 'root_box_b', children: ['root_b'], step: 2 }],
      edges: [], steps: [] });
    const twoRootsSub = diagramLesson(twoRoots, 'two_roots'), twoRootsLayout = await lib.computeGroupLayout(twoRootsSub);
    assert.equal(twoRootsSub.rootDirection, 'right', '两个顶层组保留原根方向');
    assert.ok(twoRootsLayout.groups.root_box_a.x + twoRootsLayout.groups.root_box_a.width <= twoRootsLayout.groups.root_box_b.x,
      '两个顶层组按 rootDirection 横排');
    console.log('通过：无组、单组混排和多图的显式方向更新场景缓存；重复切片与双顶层组保持正确');

    await lib.prepareDiagramScenes(l);
    const a = lib.cachedLayout(l, 'module'), b = lib.cachedLayout(l, 'flow'), eb = lib.diagramElements(l, 'flow');
    assert.ok(a && b); assert.ok(!('c' in a.nodes)); assert.deepEqual(Object.keys(b.nodes), ['c']);
    const edit = applyOps(l, [{ op: 'update', id: 'a', patch: { label: '明显更长的模块节点标签' } }]);
    await lib.prepareDiagramScenes(edit);
    assert.notEqual(lib.cachedLayout(edit, 'module'), a); assert.equal(lib.cachedLayout(edit, 'flow'), b);
    assert.equal(lib.layoutKey(l, 'flow'), lib.layoutKey(edit, 'flow')); assert.equal(lib.diagramElements(edit, 'flow'), eb);
    for (let i = 0; i < 26; i++) {
      const another = applyOps(l, [{ op: 'update', id: 'a', patch: { label: `第 ${i} 次修改` } }]);
      await lib.prepareDiagramScenes(another);
      assert.equal(lib.cachedLayout(another, 'flow'), b, '多次修改另一图不淘汰仍活跃的缓存');
      assert.equal(lib.diagramElements(another, 'flow'), eb);
    }
    const cold = applyOps(l, [{ op: 'update', id: 'a', patch: { label: '首次准备模块' } }, { op: 'update', id: 'c', patch: { label: '尚未准备链路' } }]);
    await lib.prepareDiagramScenes(cold, 'module');
    assert.ok(lib.hasDiagramScene(cold, 'module'));
    assert.equal(lib.hasDiagramScene(cold, 'flow'), false, '首屏只转换当前图');
    await lib.prepareDiagramScene(cold, 'flow');
    const readyFlow = lib.diagramElements(cold, 'flow');
    assert.strictEqual(lib.diagramElements(cold, 'flow'), readyFlow, '预建后切图复用场景');
    for (let i = 0; i < 25; i++) {
      const another = applyOps(l, [{ op: 'update', id: 'a', patch: { label: `缓存淘汰检查 ${i}` } }]);
      await lib.prepareLayout(another, 'module');
    }
    assert.equal(lib.cachedLayout(cold, 'flow'), null);
    assert.ok(lib.hasDiagramScene(cold, 'flow'), '布局条目淘汰后仍保留已计算场景');
    await lib.prepareDiagramScene(cold, 'flow');
    assert.strictEqual(lib.diagramElements(cold, 'flow'), readyFlow);
    assert.equal(lib.cachedLayout(cold, 'flow'), null, '现成场景不触发重新计算');
    const late = applyOps(l, [{ op: 'update', id: 'a', patch: { label: '延迟收到 ELK 的图' } }]);
    const dagreScene = lib.diagramElements(late, 'module');
    await lib.prepareDiagramScene(late, 'module');
    assert.notStrictEqual(lib.diagramElements(late, 'module'), dagreScene, '收到 ELK 后不能继续复用 dagre 场景');
    const painted = { elements: [], state: { width: 1200, height: 800, zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
      getSceneElements() { return this.elements; }, getAppState() { return this.state; }, updateScene(s) { if (s.elements) this.elements = s.elements; if (s.appState) Object.assign(this.state, s.appState); } };
    // 镜头回归：真实 renderStep + 可控帧队列，检查高亮位于浮层扣除后的可视区。
    const raf = globalThis.requestAnimationFrame, caf = globalThis.cancelAnimationFrame, frames = new Map(); let frameId = 0;
    globalThis.requestAnimationFrame = fn => { frames.set(++frameId, fn); return frameId; };
    globalThis.cancelAnimationFrame = id => frames.delete(id);
    const flush = () => { for (let i = 0; frames.size && i < 20; i++) { const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(performance.now() + 2000)); } assert.equal(frames.size, 0); };
    try {
      const target = validateLesson({ ...empty, nodes: [{ id: 'target', label: '被卡片遮挡时也应完整可见', step: 1 }], steps: [{ id: 1, title: '镜头', focus: ['target'] }] });
      await lib.prepareLayout(target);
      for (const [width, height, bottom, right] of [[390, 844, 396, 0], [844, 390, 273, 0], [1180, 820, 0, 364], [820, 1180, 0, 364], [1440, 900, 0, 364]]) {
        lib.setViewInsets({ bottom, right, top: 64 });
        for (const { testZoom = 4, ...options } of [{ camera: true }, { fitOverview: true }, { camera: true, panTo: ['target'] }, { camera: true, panTo: ['target'], testZoom: .5 }]) {
          // 从下缘且放大很多的位置开始，覆盖平移不足时的缩放分支。
          Object.assign(painted.state, { width, height, zoom: { value: testZoom }, scrollX: 0, scrollY: height });
          const stop = lib.renderStep(painted, target, 1, { animate: false, ...options }); flush(); stop();
          const e = painted.elements.find(e => e.id === 'target'), s = painted.state, z = s.zoom.value;
          const top = (e.y + s.scrollY) * z, end = (e.y + e.height + s.scrollY) * z;
          if (bottom || !options.panTo || testZoom === .5) {
            assert.ok(top >= 84 - .01 && end <= height - Math.max(28, bottom) + .01, `${width}×${height} 的目标应在卡片上方：${top}..${end}`);
            assert.ok((e.x + s.scrollX) * z >= 28 - .01 && (e.x + e.width + s.scrollX) * z <= width - right - 28 + .01, '目标避开右侧目录');
          }
        }
      }
      const refreshed = validateLesson({ ...target, title: '更新后标题', nodes: [{ ...target.nodes[0], label: '更新后的内容' }] });
      await lib.prepareLayout(refreshed);
      Object.assign(painted.state, { width: 820, height: 1180, zoom: { value: 1.7 }, scrollX: 123, scrollY: -456 });
      const cameraBefore = structuredClone(painted.state);
      const stop = lib.renderStep(painted, refreshed, 1, { animate: false, fitOverview: false, camera: false }); flush(); stop();
      assert.deepEqual(painted.state, cameraBefore, '课程原地替换不改变缩放或滚动');
      const selection = validateLesson({ ...empty, nodes: ['a', 'b', 'c'].map(id => ({ id, label: id, step: 1 })),
        steps: [{ id: 1, title: '一', focus: ['a'] }, { id: 2, title: '二', focus: ['b'] }] });
      await lib.prepareLayout(selection);
      const coverage = validateLesson({ ...empty,
        nodes: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id, step: 1 })),
        steps: [
          { id: 1, title: '恰好八成', focus: ['a', 'b', 'c', 'd'] },
          { id: 2, title: '不足八成', focus: ['a', 'b', 'c'] },
          { id: 3, title: '全部', focus: ['a', 'b', 'c', 'd', 'e'] },
        ],
      });
      const groupFocus = validateLesson({ ...empty,
        nodes: ['node-1', 'node-2', 'node-3', 'node-4', 'node-5'].map(id => ({ id, label: id, step: 1 })),
        groups: [{ id: 'group-1', label: '线程', children: ['node-1', 'node-2'], color: 'violet', style: 'dashed', step: 1 }],
        edges: [
          { id: 'edge-1', from: 'node-1', to: 'node-2', color: 'gray', style: 'dashed', step: 1 },
          { id: 'edge-2', from: 'node-2', to: 'node-3', color: 'red', style: 'dashed', step: 1 },
        ],
        steps: [{ id: 1, title: '总览', focus: ['group-1', 'node-1', 'node-2', 'node-3', 'node-4', 'node-5'] }],
      });
      const groupKinds = validateLesson({ ...empty,
        nodes: ['ga', 'gb', 'gc', 'gd', 'ge', 'gf', 'gg'].map(id => ({ id, label: id, step: 1 })),
        groups: [
          { id: 'outer-solid', children: ['ga', 'gb'], color: 'blue', step: 1 },
          { id: 'inner-fill', children: ['gc', 'gd'], style: 'dotted', color: 'violet', step: 1 },
          { id: 'flat-group', label: '单节点组', children: ['ge'], style: 'dashed', color: 'green', step: 1 },
        ], steps: [{ id: 1, title: '范围', focus: ['ga'] }],
      });
      const flatCoverage = validateLesson({ ...empty,
        nodes: ['fa', 'fb', 'fc', 'fd', 'fe'].map(id => ({ id, label: id, step: 1 })),
        groups: ['fa', 'fb', 'fc', 'fd', 'fe'].map(id => ({ id: `group-${id}`, children: [id], step: 1 })),
        steps: [{ id: 1, title: '八成', focus: ['fa', 'fb', 'fc', 'fd'] }],
      });
      const sequenceFocus = validateLesson({ ...empty, layout: 'sequence',
        nodes: ['s1', 's2', 's3', 's4', 's5'].map(id => ({ id, label: id, step: 1 })),
        steps: [{ id: 1, title: '时序总览', focus: ['s1', 's2', 's3', 's4'] }],
      });
      await lib.prepareLayout(coverage);
      await lib.prepareLayout(groupFocus);
      await lib.prepareLayout(groupKinds);
      await lib.prepareLayout(flatCoverage);
      await lib.prepareLayout(sequenceFocus);
      const vacantDiagram = applyOps(selection, [{ op: 'add', diagram: { id: 'empty', title: '空图' } }]);
      await lib.prepareDiagramScenes(vacantDiagram);
      const liveBefore = validateLesson({ ...empty, title: '实时渐入', nodes: [
        { id: 'anchor', label: '原节点', step: 1 }, { id: 'other', label: '另一旧节点', step: 1 },
      ], steps: [{ id: 1, title: '当前步骤', focus: ['anchor'] }] });
      const liveAfter = validateLesson({ ...liveBefore, nodes: [...liveBefore.nodes, { id: 'added', label: '新增节点', step: 2 }],
        edges: [{ id: 'added-edge', from: 'anchor', to: 'added', label: '新增边标签', step: 2 }],
        groups: [{ id: 'added-group', label: '新增组标题', children: ['added'], step: 2 }] });
      await lib.prepareLayout(liveBefore);
      await lib.prepareLayout(liveAfter);

      const previousMatchMedia = window.matchMedia, performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
      let now = 0;
      Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
      const tick = ms => {
        now += ms;
        // 保留本帧尚未调用的 id，才能像浏览器一样取消同一帧里的回调。
        for (const id of [...frames.keys()]) {
          const fn = frames.get(id);
          if (fn) { frames.delete(id); fn(now); }
        }
      };
      const settle = () => {
        for (let i = 0; frames.size && i < 100; i++) tick(32);
        assert.equal(frames.size, 0, '动画应结束且不再请求帧');
      };
      const makeApi = () => ({ elements: [], state: { width: 1180, height: 820, zoom: { value: 1 }, scrollX: 0, scrollY: 0 }, calls: [],
        getSceneElements() { return this.elements; }, getAppState() { return this.state; },
        updateScene(s) { this.calls.push({ ...s, previous: this.elements, at: now }); if (s.elements) this.elements = s.elements; if (s.appState) Object.assign(this.state, s.appState); } });
      const camera = api => ({ scrollX: api.state.scrollX, scrollY: api.state.scrollY, zoom: api.state.zoom.value });
      const cameraCalls = api => api.calls.filter(call => call.appState);
      const byId = (api, id) => api.elements.find(e => e.id === id);
      const hlStyle = (api, id) => lib.currentHighlightStyles(api)[id];
      const assertOverlay = (api, id, base, msg) => {
        const s = hlStyle(api, id);
        assert.ok(s, msg ?? `${id} 应发布叠加层描边`);
        assert.equal(s.strokeWidth, Math.max(4, (base?.strokeWidth ?? 2) + 2), msg ?? `${id} 叠加层加粗`);
        assert.notEqual(s.strokeColor, 'transparent', msg ?? `${id} 叠加层可见`);
        if (base?.strokeColor && base.strokeColor !== 'transparent') {
          assert.notEqual(s.strokeColor, base.strokeColor, msg ?? `${id} 叠加层用高亮色`);
        }
      };
      const assertSceneStroke = (el, base, msg) => {
        assert.equal(el.strokeWidth, base.strokeWidth, msg ?? '画布保留原描边宽度');
        assert.equal(el.strokeColor, base.strokeColor, msg ?? '画布保留原描边颜色');
      };
      const coarse = query => ({ matches: query === '(pointer: coarse)' });
      const reduced = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
      try {
        lib.setViewInsets({});
        window.matchMedia = reduced;
        const threshold = makeApi();
        let thresholdStop = lib.renderStep(threshold, coverage, 1, { animate: true, camera: false });
        lib.setSceneTheme(threshold, 'light');
        assert.equal(threshold.elements.filter(e => e.customData?.dlHighlight).length, 0, '恰好 80% 时不画高亮');
        assert.ok(threshold.elements.every(e => e.opacity === 100), '恰好 80% 时不调暗');
        thresholdStop();
        thresholdStop = lib.renderStep(threshold, coverage, 2, { animate: true, camera: false });
        lib.setSceneTheme(threshold, 'light');
        const partialBase = lib.diagramElements(coverage, 'main');
        assert.deepEqual(threshold.elements.map(e => e.id), partialBase.map(e => e.id), '高亮不增加场景元素');
        for (const id of ['a', 'b', 'c']) {
          const base = partialBase.find(e => e.id === id), selected = byId(threshold, id);
          assertSceneStroke(selected, base, '不足 80% 时画布保留原描边');
          assert.equal(selected.backgroundColor, base.backgroundColor);
          assertOverlay(threshold, id, base, '不足 80% 时叠加层加粗节点描边');
        }
        assert.equal(byId(threshold, 'e').opacity, 100, '不足 80% 时调暗仍生效');
        thresholdStop();
        thresholdStop = lib.renderStep(threshold, coverage, 3, { animate: true, camera: false });
        lib.setSceneTheme(threshold, 'light');
        assert.ok(threshold.elements.every(e => !e.customData?.dlHighlight && e.opacity === 100), '全选时无装饰且不调暗');
        thresholdStop(); lib.setSceneTheme(threshold, 'light');

        const sequenceApi = makeApi();
        const sequenceStop = lib.renderStep(sequenceApi, sequenceFocus, 1, { animate: true, camera: false });
        lib.setSceneTheme(sequenceApi, 'light');
        const sequenceLines = sequenceApi.elements.filter(e => e.type === 'line');
        assert.equal(sequenceLines.length, 5);
        assert.ok(sequenceLines.every(e => e.strokeStyle === 'dashed'), '生命线不参与语义线型映射');
        assert.ok(sequenceApi.elements.every(e => !e.customData?.dlHighlight && e.opacity === 100), '参与者的生命线计入八成覆盖');
        sequenceStop(); lib.setSceneTheme(sequenceApi, 'light');

        const grouped = makeApi();
        const groupedStop = lib.renderStep(grouped, groupFocus, 1, { animate: false, camera: false, focusOverride: ['node-1', 'group-1', 'edge-1'] });
        const groupedBase = lib.diagramElements(groupFocus, 'main');
        const groupBaseById = new Map(groupedBase.map(e => [e.id, e]));
        assert.deepEqual(grouped.elements.map(e => e.id), groupedBase.map(e => e.id), '节点、组和连线高亮都不增加元素');
        assert.ok(grouped.elements.every(e => !e.id.startsWith('__hl-')));
        assert.ok(grouped.elements.every(e => e.strokeStyle === groupBaseById.get(e.id).strokeStyle), '不新增虚线装饰，也保留语义虚线');
        assertSceneStroke(byId(grouped, 'node-1'), groupBaseById.get('node-1'), '节点画布保留原描边');
        assertOverlay(grouped, 'node-1', groupBaseById.get('node-1'));
        assert.equal(byId(grouped, 'edge-1').strokeWidth, 4, '点名连线时加粗连线本身');
        assert.notEqual(byId(grouped, 'edge-1').strokeColor, groupBaseById.get('edge-1').strokeColor);
        assert.equal(byId(grouped, 'group-1').strokeColor, 'transparent');
        assert.equal(byId(grouped, 'group-1').strokeWidth, groupBaseById.get('group-1').strokeWidth);
        assertOverlay(grouped, 'group-1', groupBaseById.get('group-1'), '点名无描边组时叠加层用可见描边');
        assert.notEqual(byId(grouped, 'group-1').backgroundColor, groupBaseById.get('group-1').backgroundColor, '点名无描边组时加深底色');
        groupedStop();
        const fullGroup = lib.renderStep(grouped, groupFocus, 1, { animate: true, camera: false });
        lib.setSceneTheme(grouped, 'light');
        assert.ok(grouped.elements.every(e => !e.customData?.dlHighlight && e.opacity === 100), '全部节点与组被聚焦时，连线计入覆盖范围');
        fullGroup(); lib.setSceneTheme(grouped, 'light');

        const flatOverview = makeApi();
        const flatOverviewStop = lib.renderStep(flatOverview, flatCoverage, 1, { animate: true, camera: false });
        assert.ok(['fa', 'fb', 'fc', 'fd'].every(id => byId(flatOverview, id).strokeWidth === 2), '透明的拍平组不计入总览分母');
        flatOverviewStop();

        const kinds = makeApi(), kindsBase = new Map(lib.diagramElements(groupKinds, 'main').map(e => [e.id, e]));
        let kindsStop = lib.renderStep(kinds, groupKinds, 1, { animate: false, camera: false, focusOverride: ['outer-solid'] });
        assertSceneStroke(byId(kinds, 'outer-solid'), kindsBase.get('outer-solid'), '实线外组画布保留原描边');
        assert.equal(byId(kinds, 'outer-solid').strokeStyle, 'solid');
        assertOverlay(kinds, 'outer-solid', kindsBase.get('outer-solid'), '实线外组叠加层加粗描边');
        kindsStop = lib.renderStep(kinds, groupKinds, 1, { animate: false, camera: false, focusOverride: ['inner-fill'] });
        assert.equal(byId(kinds, 'outer-solid').strokeWidth, kindsBase.get('outer-solid').strokeWidth);
        assert.equal(byId(kinds, 'outer-solid').strokeColor, kindsBase.get('outer-solid').strokeColor);
        assert.equal(byId(kinds, 'inner-fill').strokeColor, 'transparent');
        assert.notEqual(byId(kinds, 'inner-fill').backgroundColor, kindsBase.get('inner-fill').backgroundColor);
        assertOverlay(kinds, 'inner-fill', kindsBase.get('inner-fill'), '内层组叠加层用可见描边');
        kindsStop = lib.renderStep(kinds, groupKinds, 1, { animate: false, camera: false, focusOverride: ['flat-group'] });
        assert.equal(byId(kinds, 'inner-fill').backgroundColor, kindsBase.get('inner-fill').backgroundColor);
        assert.equal(byId(kinds, 'flat-group').strokeColor, 'transparent');
        assert.equal(byId(kinds, 'flat-group').backgroundColor, 'transparent');
        assertSceneStroke(byId(kinds, 'ge'), kindsBase.get('ge'), '拍平组焦点的画布保留原描边');
        assertOverlay(kinds, 'ge', kindsBase.get('ge'), '点名拍平组时用唯一子节点表示焦点');
        lib.setSceneTheme(kinds, 'light');
        const groupTitle = kinds.elements.find(e => e.type === 'text' && e.customData?.dlOwner === 'flat-group');
        assert.ok(groupTitle && groupTitle.opacity === 100, '拍平组标题随所属组保持全亮');
        assert.equal(byId(kinds, 'gf').opacity, 100);
        const kindIds = new Set([...groupKinds.nodes, ...groupKinds.groups, ...groupKinds.edges].map(e => e.id));
        const selectedNode = byId(kinds, 'ge');
        assert.equal(hitTest(kinds.elements, selectedNode.x + selectedNode.width / 2, selectedNode.y + selectedNode.height / 2, 1, kindIds), 'ge', '高亮节点仍可点击');
        assert.equal(hitTest(kinds.elements, groupTitle.x + groupTitle.width / 2, groupTitle.y + groupTitle.height / 2, 1, kindIds), 'flat-group', '拍平组标题仍可点击');
        kindsStop = lib.renderStep(kinds, groupKinds, 1, { animate: false, camera: false, focusOverride: ['gf'] });
        assert.equal(kinds.elements.find(e => e.id === groupTitle.id).opacity, 100, '取消组焦点时标题跟随调暗');
        assert.equal(byId(kinds, 'ge').strokeWidth, kindsBase.get('ge').strokeWidth);
        kindsStop(); lib.setSceneTheme(kinds, 'light');

        const themed = makeApi(); themed.state.theme = 'dark';
        const themedStop = lib.renderStep(themed, selection, 1, { animate: false, camera: false });
        const baseAThemed = lib.diagramElements(selection, 'main').find(e => e.id === 'a');
        const baseStroke = baseAThemed.strokeColor;
        const channels = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
        const darkerSource = hlStyle(themed, 'a').strokeColor;
        assertSceneStroke(byId(themed, 'a'), baseAThemed, '主题切换不改画布描边');
        assert.ok(channels(darkerSource).every((value, i) => value < channels(baseStroke)[i]), '夜间反相后叠加层高亮描边更亮');
        lib.setSceneTheme(themed, 'light');
        assertSceneStroke(byId(themed, 'a'), baseAThemed, '切到日间仍不改画布描边');
        assert.ok(channels(hlStyle(themed, 'a').strokeColor).every((value, i) => value > channels(baseStroke)[i]), '切换日间后叠加层描边向白色提亮');
        assert.equal(hlStyle(themed, 'a').strokeWidth, 4);
        lib.setSceneTheme(themed, 'dark');
        assert.equal(hlStyle(themed, 'a').strokeColor, darkerSource, '切换主题时保留高亮并重新着色');
        assertSceneStroke(byId(themed, 'a'), baseAThemed, '切回夜间仍不改画布描边');
        themedStop();

        const savedSearch = window.location.search, savedSelection = globalThis.__dlSel;
        try {
          delete globalThis.__dlSel;
          window.location.search = '?sel=fill';
          assert.equal(lib.selectionMode(), 'fill', 'URL 参数选择填充高亮');
          window.matchMedia = coarse;
          const fill = makeApi(), selectionBase = new Map(lib.diagramElements(selection, 'main').map(e => [e.id, e]));
          let fillStop = lib.renderStep(fill, selection, 1, { animate: true, camera: false });
          assert.notEqual(byId(fill, 'a').backgroundColor, selectionBase.get('a').backgroundColor);
          assert.equal(byId(fill, 'a').strokeWidth, selectionBase.get('a').strokeWidth);
          assert.equal(byId(fill, 'a').strokeColor, selectionBase.get('a').strokeColor);
          assert.equal(frames.size, 0, '填充变体不闪烁');
          window.location.search = '?sel=unknown';
          assert.equal(lib.selectionMode(), 'stroke', '其他参数使用默认描边高亮');
          fillStop = lib.renderStep(fill, selection, 2, { animate: false, camera: false });
          assert.equal(byId(fill, 'a').backgroundColor, selectionBase.get('a').backgroundColor, '取消填充高亮后恢复原底色');
          assert.equal(byId(fill, 'a').strokeWidth, selectionBase.get('a').strokeWidth);
          assertSceneStroke(byId(fill, 'b'), selectionBase.get('b'), '切到描边模式后画布仍保留原描边');
          assertOverlay(fill, 'b', selectionBase.get('b'));
          globalThis.__dlSel = 'fill'; window.location.search = '?sel=stroke';
          assert.equal(lib.selectionMode(), 'fill', '测试开关可覆盖 URL');
          fillStop = lib.renderStep(fill, groupFocus, 1, { animate: true, camera: false, focusOverride: ['node-1', 'group-1', 'edge-2'] });
          assert.equal(byId(fill, 'node-1').strokeWidth, groupBaseById.get('node-1').strokeWidth);
          assert.notEqual(byId(fill, 'node-1').backgroundColor, groupBaseById.get('node-1').backgroundColor);
          assert.equal(byId(fill, 'edge-2').strokeWidth, 4, '填充变体仍加粗被点名的连线');
          assert.equal(byId(fill, 'edge-2').strokeStyle, 'solid', '画布连线一律实线（11-11），虚线只由流动层画');
          assert.equal(byId(fill, 'group-1').strokeColor, 'transparent');
          assertOverlay(fill, 'group-1', groupBaseById.get('group-1'), '填充变体里无描边组也发布可见叠加层描边');
          assert.notEqual(byId(fill, 'group-1').backgroundColor, groupBaseById.get('group-1').backgroundColor);
          assert.equal(frames.size, 0, '填充变体的组和连线也不闪烁');
          globalThis.__dlSel = 'stroke'; window.location.search = '?sel=fill';
          assert.equal(lib.selectionMode(), 'stroke');
          fillStop();
        } finally {
          if (savedSelection === undefined) delete globalThis.__dlSel; else globalThis.__dlSel = savedSelection;
          if (savedSearch === undefined) delete window.location.search; else window.location.search = savedSearch;
        }

        window.matchMedia = coarse;
        const steady = makeApi(), steadyBase = lib.diagramElements(selection, 'main'), baseA = steadyBase.find(e => e.id === 'a');
        const baseSnapshot = JSON.stringify(steadyBase), steadyDone = [];
        let steadyStop = lib.renderStep(steady, selection, 1, { animate: true, camera: false,
          onFlashDone: completed => {
            assertSceneStroke(byId(steady, 'a'), baseA, '回调前画布仍是原描边');
            assert.equal(hlStyle(steady, 'a').strokeWidth, 4, '回调前叠加层描边已到终值');
            steadyDone.push(completed);
          } });
        const brightColor = hlStyle(steady, 'a').strokeColor;
        assert.notEqual(brightColor, baseA.strokeColor);
        assertSceneStroke(byId(steady, 'a'), baseA);
        assert.equal(byId(steady, 'a').backgroundColor, baseA.backgroundColor);
        assert.deepEqual(steadyDone, [true], '高亮在 renderStep 返回前同步完成');
        assert.equal(frames.size, 0, '高亮不请求闪烁帧');
        const afterSelection = steady.calls.length;
        tick(224); tick(1000);
        assertSceneStroke(byId(steady, 'a'), baseA, '选中时画布描边保持原样');
        assert.equal(hlStyle(steady, 'a').strokeWidth, 4, '选中叠加层描边保持常亮');
        assert.equal(hlStyle(steady, 'a').strokeColor, brightColor);
        assert.equal(steady.calls.length, afterSelection, '高亮不会产生逐帧场景更新');
        // 宽屏点空白保留卡片，但显式空焦点应恢复描边、底色和透明度，且不移动镜头。
        const beforeBlankCamera = { scrollX: steady.state.scrollX, scrollY: steady.state.scrollY, zoom: steady.state.zoom };
        lib.setSceneTheme(steady, 'light'); tick(224);
        steadyStop = lib.renderStep(steady, selection, 1, { animate: true, camera: false, focusOverride: [] });
        lib.setSceneTheme(steady, 'light'); tick(224);
        for (const el of steady.elements) {
          const base = steadyBase.find(item => item.id === el.id);
          assert.equal(el.strokeWidth, base.strokeWidth, `${el.id} 空白后恢复原描边`);
          assert.equal(el.strokeColor, base.strokeColor);
          assert.equal(el.backgroundColor, base.backgroundColor);
          assert.equal(el.opacity, base.opacity);
        }
        assert.deepEqual({ scrollX: steady.state.scrollX, scrollY: steady.state.scrollY, zoom: steady.state.zoom }, beforeBlankCamera);
        steadyStop = lib.renderStep(steady, selection, 1, { animate: true, camera: false });
        steadyStop(); steadyStop(); tick(1000);
        assert.deepEqual(steadyDone, [true], '重复 cleanup 和时间推进都不会再次回调');
        assertSceneStroke(byId(steady, 'a'), baseA);
        assert.equal(hlStyle(steady, 'a').strokeWidth, 4);
        assert.equal(frames.size, 0);
        steadyStop = lib.renderStep(steady, selection, 2, { animate: false, camera: false });
        assert.equal(byId(steady, 'a').strokeWidth, baseA.strokeWidth);
        assert.equal(byId(steady, 'a').strokeColor, baseA.strokeColor);
        assert.equal(byId(steady, 'a').backgroundColor, baseA.backgroundColor);
        assert.ok(!hlStyle(steady, 'a'), '切走后旧节点不再出现在叠加层');
        steadyStop = lib.renderStep(steady, selection, 1, { animate: false, camera: false });
        assertSceneStroke(byId(steady, 'a'), baseA, '多次选择不会改画布描边');
        assert.equal(hlStyle(steady, 'a').strokeWidth, 4, '多次选择不会累计加粗');
        assert.equal(hlStyle(steady, 'a').strokeColor, brightColor);
        assert.equal(JSON.stringify(steadyBase), baseSnapshot, '基础场景不被高亮修改');
        steadyStop();
        steadyStop = lib.renderStep(steady, selection, 1, { animate: true, camera: false });
        const nextStep = lib.renderStep(steady, selection, 2, { animate: false, camera: false });
        const baseB = steadyBase.find(e => e.id === 'b');
        assert.equal(byId(steady, 'a').strokeWidth, baseA.strokeWidth, '新步骤恢复旧节点的基础描边');
        assert.equal(byId(steady, 'a').strokeColor, baseA.strokeColor);
        assertSceneStroke(byId(steady, 'b'), baseB);
        assert.equal(hlStyle(steady, 'b').strokeWidth, 4);
        steadyStop();
        assert.equal(hlStyle(steady, 'b').strokeWidth, 4, '旧 cleanup 不影响新步骤的高亮');
        nextStep();

        window.matchMedia = coarse;
        const touch = makeApi();
        const first = lib.renderStep(touch, selection, 1, { animate: true, camera: true });
        const touchBaseA = lib.diagramElements(selection, 'main').find(e => e.id === 'a');
        const touchStroke = hlStyle(touch, 'a').strokeColor;
        assertSceneStroke(byId(touch, 'a'), touchBaseA, '画布保留原描边');
        assertOverlay(touch, 'a', touchBaseA, '节点自身描边进入高亮态');
        lib.setSceneTheme(touch, 'light');
        assert.equal(byId(touch, 'c').opacity, 100, '触屏调暗从当前值开始');
        tick(16);
        assert.equal(byId(touch, 'c').opacity, 100, '不再调暗其他部分');
        tick(16); tick(64); tick(64);
        assert.ok(cameraCalls(touch).length >= 2, '触屏镜头有多个插值帧');
        assert.ok(cameraCalls(touch).every(call => !call.elements), '镜头帧只更新 appState');
        assertSceneStroke(byId(touch, 'a'), touchBaseA, '触屏镜头运动期间画布描边不变');
        assert.equal(hlStyle(touch, 'a').strokeWidth, 4, '触屏镜头运动期间叠加层保持常亮');
        tick(40);
        assert.equal(byId(touch, 'c').opacity, 100, '调暗在 200ms 到达终值');
        tick(500);
        assert.equal(hlStyle(touch, 'a').strokeWidth, 4, '时间推进后描边保持常亮');
        tick(200);
        assert.equal(hlStyle(touch, 'a').strokeWidth, 4);
        assert.equal(hlStyle(touch, 'a').strokeColor, touchStroke);
        settle();
        assert.ok(touch.calls.filter(call => call.elements).every(call => {
          const a = call.elements.find(el => el.id === 'a');
          return a?.strokeWidth === touchBaseA.strokeWidth && a.strokeColor === touchBaseA.strokeColor;
        }), '调暗和镜头运动期间画布描边保持原样、高亮不往返');
        assert.equal(byId(touch, 'c').opacity, 100);
        const unchanged = byId(touch, 'c'), oldA = byId(touch, 'a');
        const updates = touch.calls.length;
        lib.setSceneTheme(touch, 'light'); assert.equal(touch.calls.length, updates, '无变化不更新场景');
        first();
        const second = lib.renderStep(touch, selection, 2, { animate: true, camera: true });
        assert.strictEqual(byId(touch, 'c'), unchanged, '不变元素保留引用');
        assert.strictEqual(byId(touch, 'a'), oldA, '画布描边未改时旧焦点保留引用');
        assert.ok(!hlStyle(touch, 'a'), '切到下一步后旧焦点离开叠加层');
        assert.equal(hlStyle(touch, 'b').strokeWidth, 4, '新焦点出现在叠加层');
        settle(); second();
        lib.setSceneTheme(touch, 'light');
        assert.equal(byId(touch, 'c').opacity, 100, '触屏关闭调暗也有过渡');
        settle(); assert.equal(byId(touch, 'c').opacity, 100);

        const quick = makeApi();
        const moving = lib.renderStep(quick, selection, 1, { animate: true, camera: true });
        tick(16); tick(16); tick(96);
        const interrupted = camera(quick);
        const resumed = lib.renderStep(quick, selection, 2, { animate: true, camera: true });
        moving(); // 旧 cleanup 即使晚到，也不能取消新动画。
        tick(16); tick(16); const cameraStart = now; tick(0);
        const restarted = camera(quick);
        for (const key of ['scrollX', 'scrollY', 'zoom']) assert.ok(Math.abs(restarted[key] - interrupted[key]) < 1e-8, `快速切步从当前 ${key} 接续`);
        tick(64); tick(64);
        assert.ok(cameraCalls(quick).length >= 4 && cameraCalls(quick).every(call => !call.elements));
        settle();
        assert.ok(cameraCalls(quick).at(-1).at - cameraStart >= 380 && cameraCalls(quick).at(-1).at - cameraStart < 412, '镜头插值约 380ms');
        resumed();

        const pan = makeApi(); Object.assign(pan.state, { scrollX: -5000, scrollY: -5000 });
        let panTarget;
        const panStop = lib.renderStep(pan, selection, 1, { animate: false, camera: true, panTo: ['b'], onCameraTarget: target => { panTarget = target; } });
        tick(16); tick(16); const panStart = now; tick(64); tick(64);
        assert.ok(cameraCalls(pan).length >= 2, '触屏点击平移有多个插值帧');
        assert.equal(pan.state.zoom.value, 1, '平移不改变缩放');
        assert.ok(cameraCalls(pan).every(call => !call.elements));
        settle();
        assert.ok(cameraCalls(pan).at(-1).at - panStart >= 300 && cameraCalls(pan).at(-1).at - panStart < 332, '平移约 300ms');
        assert.deepEqual(camera(pan), { scrollX: panTarget.scrollX, scrollY: panTarget.scrollY, zoom: panTarget.zoom.value }, '平移报告最终镜头');
        panStop();

        const visiblePan = makeApi(), visibleElement = lib.diagramElements(selection, 'main').find(e => e.id === 'b');
        visiblePan.state.scrollX = 48 - visibleElement.x; visiblePan.state.scrollY = 104 - visibleElement.y;
        let visibleTarget; const visibleDone = [];
        const visibleStop = lib.renderStep(visiblePan, selection, 1, { animate: false, camera: true, panTo: ['b'],
          onCameraTarget: target => { visibleTarget = target; }, onCameraDone: completed => visibleDone.push(completed) });
        tick(16); tick(16);
        assert.deepEqual(camera(visiblePan), { scrollX: visibleTarget.scrollX, scrollY: visibleTarget.scrollY, zoom: visibleTarget.zoom.value }, '已在视野内也报告当前镜头');
        assert.deepEqual(visibleDone, [true]); assert.equal(cameraCalls(visiblePan).length, 0); visibleStop();

        const savedCamera = { scrollX: 340, scrollY: -210, zoom: { value: 0.55 } };
        const remembered = makeApi(); Object.assign(remembered.state, { scrollX: -300, scrollY: 180, zoom: { value: 1.2 } });
        let rememberedTarget; const rememberedDone = [];
        const restoreStop = lib.renderStep(remembered, selection, 2, { animate: true, camera: false, restoreCamera: savedCamera,
          onCameraTarget: target => { rememberedTarget = target; }, onCameraDone: completed => rememberedDone.push(completed) });
        tick(16); tick(16); tick(64); tick(64);
        assert.ok(cameraCalls(remembered).length >= 2 && remembered.state.scrollX !== savedCamera.scrollX, '切回图时从当前镜头逐帧恢复记忆位置');
        assert.deepEqual(rememberedTarget, savedCamera, '切图进行中报告最终镜头，供记忆使用');
        assert.equal(hlStyle(remembered, 'b').strokeWidth, 4, '切图恢复镜头时叠加层描边保持常亮');
        assert.ok(cameraCalls(remembered).every(call => !call.elements), '恢复镜头帧只更新 appState');
        settle();
        assert.ok(Math.abs(remembered.state.scrollX - savedCamera.scrollX) < 1e-8 && Math.abs(remembered.state.scrollY - savedCamera.scrollY) < 1e-8);
        assert.ok(Math.abs(remembered.state.zoom.value - savedCamera.zoom.value) < 1e-8, '切图恢复保存的缩放');
        assert.deepEqual(rememberedDone, [true]); restoreStop(); assert.deepEqual(rememberedDone, [true], '完成后 cleanup 不重复结束');

        const racing = makeApi(); let racingTarget; const racingDone = [];
        const racingStop = lib.renderStep(racing, selection, 2, { animate: false, restoreCamera: savedCamera,
          onCameraTarget: target => { racingTarget = target; }, onCameraDone: completed => racingDone.push(completed) });
        tick(16); tick(16); tick(64);
        assert.deepEqual(racingTarget, savedCamera);
        const racingMidpoint = camera(racing);
        const racingNext = lib.renderStep(racing, selection, 1, { animate: false, camera: true });
        assert.deepEqual(racingDone, [false], '快速切图先取消旧镜头'); racingStop(); assert.deepEqual(racingDone, [false]);
        tick(16); tick(16); tick(0);
        for (const key of ['scrollX', 'scrollY', 'zoom']) assert.ok(Math.abs(camera(racing)[key] - racingMidpoint[key]) < 1e-8, '新镜头从真实中途位置启动');
        settle(); racingNext();

        const waitingDone = [];
        const waiting = lib.renderStep(makeApi(), selection, 1, { animate: false, fitOverview: true, animateOverview: true, onCameraDone: completed => waitingDone.push(completed) });
        waiting(); assert.deepEqual(waitingDone, [false], '镜头尚未开始时取消也报告未完成');

        const emptyDone = [];
        const emptyStop = lib.renderStep(makeApi(), vacantDiagram, 1, { diagramId: 'empty', animate: false, fitOverview: true, animateOverview: true,
          onCameraDone: completed => emptyDone.push(completed) });
        tick(16); tick(16);
        assert.deepEqual(emptyDone, [false], '空图没有取景目标，不把旧镜头当成记忆');
        emptyStop(); assert.deepEqual(emptyDone, [false]);

        const manipulated = makeApi(), manipulationDone = [];
        const manipulationStop = lib.renderStep(manipulated, selection, 1, { animate: true, restoreCamera: savedCamera,
          onCameraDone: completed => manipulationDone.push(completed) });
        tick(16); tick(16); tick(64);
        lib.cancelCamera(manipulated); lib.cancelCamera(manipulated);
        assert.deepEqual(manipulationDone, [false], '手势只取消镜头并只报告一次');
        manipulated.updateScene({ appState: { scrollX: manipulated.state.scrollX + 150 } });
        const manualCamera = camera(manipulated);
        tick(64);
        assert.deepEqual(camera(manipulated), manualCamera, '手动拖动后动画不覆盖用户镜头');
        assert.equal(hlStyle(manipulated, 'a').strokeWidth, 4, '取消镜头后叠加层高亮保持常亮');
        assert.equal(frames.size, 0, '取消镜头后无需高亮帧');
        settle(); assert.deepEqual(camera(manipulated), manualCamera); manipulationStop();
        assert.deepEqual(manipulationDone, [false]);

        const pendingView = makeApi(), pendingDone = [];
        const pendingStop = lib.renderStep(pendingView, selection, 1, { animate: false, fitOverview: true, animateOverview: true,
          onCameraDone: completed => pendingDone.push(completed) });
        lib.cancelCamera(pendingView); tick(16); tick(16);
        assert.equal(cameraCalls(pendingView).length, 0, '手势可以取消等待场景就绪的镜头');
        assert.deepEqual(pendingDone, [false]); pendingStop();

        const switchedOverview = makeApi(); let fitted = 0;
        const switchedStop = lib.renderStep(switchedOverview, selection, 1, { animate: true, fitOverview: true, animateOverview: true, onFitted: () => fitted++ });
        tick(16); tick(16); tick(64); tick(64);
        assert.ok(cameraCalls(switchedOverview).length >= 2, '首次切到另一张图时平滑取总览');
        assert.equal(hlStyle(switchedOverview, 'a').strokeWidth, 4, '切图取景时叠加层描边保持常亮');
        settle(); assert.equal(fitted, 1); switchedStop();

        const firstOverview = makeApi(); let overviewTarget; const overviewDone = [], overviewHighlightDone = [];
        const firstOverviewStop = lib.renderStep(firstOverview, coverage, 1, { animate: true, fitOverview: true,
          onCameraTarget: target => { overviewTarget = target; }, onCameraDone: completed => overviewDone.push(completed),
          onFlashDone: completed => overviewHighlightDone.push(completed) });
        assert.deepEqual(overviewHighlightDone, [true], '首屏总览同步完成高亮回调');
        assert.ok(firstOverview.elements.every(el => {
          const base = partialBase.find(item => item.id === el.id);
          return !el.customData?.dlHighlight && el.strokeWidth === base.strokeWidth
            && el.strokeColor === base.strokeColor && el.backgroundColor === base.backgroundColor;
        }), '首屏焦点覆盖八成时不高亮');
        tick(16); tick(16);
        assert.equal(cameraCalls(firstOverview).length, 1, '课程首屏仍直接取总览');
        assert.deepEqual(camera(firstOverview), { scrollX: overviewTarget.scrollX, scrollY: overviewTarget.scrollY, zoom: overviewTarget.zoom.value });
        assert.deepEqual(overviewDone, [true]);
        assert.equal(frames.size, 0, '课程首屏不请求高亮帧'); firstOverviewStop();
        assert.deepEqual(overviewHighlightDone, [true], '首屏 cleanup 不重复回调');

        const firstPartial = makeApi();
        const firstPartialStop = lib.renderStep(firstPartial, selection, 1, { animate: true, fitOverview: true });
        assert.equal(hlStyle(firstPartial, 'a').strokeWidth, 4, '首屏焦点不足八成时叠加层直接高亮');
        tick(16); tick(16);
        assert.equal(frames.size, 0, '首屏已有高亮也不请求闪烁帧');
        firstPartialStop();

        const cancelledTarget = makeApi(), cancelledTargetDone = [];
        const cancelFromCallback = lib.renderStep(cancelledTarget, selection, 1, { animate: false, camera: true,
          onCameraTarget: () => lib.cancelCamera(cancelledTarget), onCameraDone: completed => cancelledTargetDone.push(completed) });
        tick(16); tick(16);
        assert.equal(cameraCalls(cancelledTarget).length, 0, '目标回调中取消后不再更新镜头');
        assert.deepEqual(cancelledTargetDone, [false]); assert.equal(frames.size, 0); cancelFromCallback();

        const takeover = makeApi(), takeoverMarker = { camera: null };
        const takeoverStop = lib.renderStep(takeover, selection, 1, { animate: false, camera: true,
          onCameraTarget: target => { takeoverMarker.camera = target; }, onCameraDone: completed => { if (completed) takeoverMarker.camera = null; } });
        tick(16); tick(16); tick(64);
        const takeoverTarget = takeoverMarker.camera;
        assert.ok(takeoverTarget && (takeover.state.scrollX !== takeoverTarget.scrollX || takeover.state.scrollY !== takeoverTarget.scrollY || takeover.state.zoom.value !== takeoverTarget.zoom.value), '后续自动取景报告目标而不是中途位置');
        takeoverStop(); assert.strictEqual(takeoverMarker.camera, takeoverTarget, '自动取景中再次切图仍保留目标');

        window.matchMedia = reduced;
        const immediate = makeApi();
        const immediateStop = lib.renderStep(immediate, selection, 1, { animate: true, camera: true });
        lib.setSceneTheme(immediate, 'light');
        assert.equal(byId(immediate, 'c').opacity, 100, 'reduced-motion 调暗直接到位');
        assert.equal(hlStyle(immediate, 'a').strokeWidth, 4, 'reduced-motion 叠加层直接进入描边高亮态');
        tick(16); tick(16);
        assert.equal(cameraCalls(immediate).length, 1, 'reduced-motion 镜头只更新一次');
        assert.equal(frames.size, 0, 'reduced-motion 不继续请求动画帧');
        immediateStop(); lib.setSceneTheme(immediate, 'light');
        assert.equal(byId(immediate, 'c').opacity, 100, 'reduced-motion 关闭调暗直接到位');
        const reducedRestore = makeApi();
        const reducedRestoreStop = lib.renderStep(reducedRestore, selection, 2, { animate: true, restoreCamera: savedCamera });
        tick(16); tick(16);
        assert.equal(cameraCalls(reducedRestore).length, 1, 'reduced-motion 恢复切图镜头直接到位');
        assert.equal(frames.size, 0, 'reduced-motion 切图不闪');
        assert.ok(Math.abs(reducedRestore.state.scrollX - savedCamera.scrollX) < 1e-8 && Math.abs(reducedRestore.state.zoom.value - savedCamera.zoom.value) < 1e-8);
        reducedRestoreStop();

        // 先测出目标缩放，再以相差 0.3% 的缩放重新取景。
        const zoomProbe = makeApi(), probeStop = lib.renderStep(zoomProbe, selection, 1, { animate: false, camera: true });
        tick(16); tick(16); probeStop();
        const initialZoom = zoomProbe.state.zoom.value * 1.003;
        window.matchMedia = coarse;
        const nearlySameZoom = makeApi(); nearlySameZoom.state.zoom = { value: initialZoom };
        let nearAutoTarget;
        const zoomStop = lib.renderStep(nearlySameZoom, selection, 1, { animate: false, camera: true, onCameraTarget: target => { nearAutoTarget = target; } });
        tick(16); tick(16); tick(64); tick(64); settle();
        assert.ok(cameraCalls(nearlySameZoom).length >= 2);
        assert.ok(cameraCalls(nearlySameZoom).every(call => !call.appState.zoom || call.appState.zoom.value === initialZoom), '缩放差小于 0.5% 时只插值滚动');
        assert.equal(nearAutoTarget.zoom.value, initialZoom, '自动取景报告实际保留的缩放');
        assert.equal(nearlySameZoom.state.zoom.value, initialZoom); zoomStop();
        // Escape can interrupt teaching within 0.5% of the saved zoom. Restores
        // must reach that exact saved camera, even though auto-framing may keep it.
        const nearSavedCamera = { scrollX: 187, scrollY: 223, zoom: { value: 0.7 } };
        const interruptedZoom = 0.7023198043624976;
        for (const reducedMotion of [false, true]) {
          window.matchMedia = reducedMotion ? reduced : coarse;
          const nearSaved = makeApi(); nearSaved.state.zoom = { value: interruptedZoom };
          let nearTarget; const nearDone = [];
          const nearSavedStop = lib.renderStep(nearSaved, selection, 1, { animate: false, restoreCamera: nearSavedCamera,
            onCameraTarget: target => { nearTarget = target; }, onCameraDone: completed => nearDone.push(completed) });
          tick(16); tick(16); tick(64); tick(64); settle();
          assert.deepEqual(camera(nearSaved), { scrollX: 187, scrollY: 223, zoom: 0.7 }, '恢复镜头必须精确到保存的缩放，不能保留中断时的小差值');
          assert.deepEqual(nearTarget, nearSavedCamera, '恢复镜头报告精确目标，而非近似中途缩放');
          const calls = cameraCalls(nearSaved);
          if (reducedMotion) assert.equal(calls.length, 1, 'reduced-motion 一次精确恢复，不增加动画');
          else {
            assert.ok(calls.length > 1, '相近缩放恢复仍逐帧平移');
            assert.ok(calls.slice(0, -1).every(call => !call.appState.zoom), '到最终帧前仍只插值滚动');
          }
          assert.deepEqual(calls.at(-1).appState, nearSavedCamera, '最后一帧写回完整保存镜头');
          assert.deepEqual(nearDone, [true]); nearSavedStop(); assert.deepEqual(nearDone, [true]);
        }
        window.matchMedia = coarse;
        const cancelledNear = makeApi(); cancelledNear.state.zoom = { value: interruptedZoom };
        const cancelledNearDone = [];
        const cancelledNearStop = lib.renderStep(cancelledNear, selection, 1, { animate: false, restoreCamera: nearSavedCamera,
          onCameraDone: completed => cancelledNearDone.push(completed) });
        tick(16); tick(16); tick(64);
        assert.equal(cancelledNear.state.zoom.value, interruptedZoom, '恢复未完成时不抢先写回目标缩放');
        const cancelledNearCamera = camera(cancelledNear);
        lib.cancelCamera(cancelledNear); settle();
        assert.deepEqual(camera(cancelledNear), cancelledNearCamera, '中途取消不会在迟到帧恢复目标');
        assert.deepEqual(cancelledNearDone, [false]); cancelledNearStop(); assert.deepEqual(cancelledNearDone, [false]);

        const fading = makeApi(), original = lib.renderStep(fading, liveBefore, 1, { animate: false, camera: false });
        lib.setSceneTheme(fading, 'light'); settle(); original();
        const ids = new Set(['added', 'added-edge', 'added-group']);
        const belongsToNew = e => ids.has(e.id) || ids.has(e.containerId) || ids.has(e.customData?.dlOwner);
        const beforeCamera = camera(fading), baseScene = lib.diagramElements(liveAfter, 'main');
        const fadeStart = now, appear = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false, appearIds: ids });
        const newElements = fading.elements.filter(belongsToNew);
        assert.ok(newElements.some(e => e.id === 'added') && newElements.some(e => e.id === 'added-edge') && newElements.some(e => e.id === 'added-group'));
        assert.ok(newElements.some(e => e.containerId === 'added'), '新增节点文字一起渐入');
        assert.ok(newElements.some(e => e.customData?.dlOwner === 'added-edge') && newElements.some(e => e.customData?.dlOwner === 'added-group'), '边标签和组标题一起渐入');
        assert.ok(newElements.every(e => e.opacity === 0), '新增元素从透明开始');
        const firstFadeCall = fading.calls.length;
        for (let i = 0; i < 6; i++) tick(16);
        assert.ok(byId(fading, 'added').opacity > 6 && byId(fading, 'added').opacity < 100, '调暗目标使用 ease-out 渐入');
        for (let i = 0; frames.size && i < 32; i++) tick(16);
        assert.equal(frames.size, 0);
        assert.ok(now - fadeStart >= 400 && now - fadeStart < 432, '渐入约 400ms');
        assert.ok(fading.elements.filter(belongsToNew).every(e => e.opacity === 100), '渐入到调暗后的终值');
        assert.deepEqual(camera(fading), beforeCamera, '实时更新渐入不移动镜头');
        assert.strictEqual(lib.diagramElements(liveAfter, 'main'), baseScene, '渐入不重新布局');
        const fadeCalls = fading.calls.slice(firstFadeCall).filter(call => call.elements);
        assert.ok(fadeCalls.length > 1, '渐入使用多个帧');
        for (let i = 0; i < fadeCalls.length; i++) {
          const call = fadeCalls[i];
          if (i) assert.ok(call.at - fadeCalls[i - 1].at >= 32, '渐入帧更新间隔至少 32ms');
          const previousById = new Map(call.previous.map(e => [e.id, e]));
          for (const el of call.elements) if (!belongsToNew(el)) assert.strictEqual(el, previousById.get(el.id), `渐入保持未新增元素 ${el.id} 的引用`);
        }
        appear();

        const interruptedAppear = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false, appearIds: ids });
        tick(96);
        assert.ok(byId(fading, 'added').opacity > 0 && byId(fading, 'added').opacity < 100);
        interruptedAppear();
        assert.ok(fading.elements.filter(belongsToNew).every(e => e.opacity === 100), '没有后续重绘时 cleanup 也恢复终值');
        const repaint = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false });
        assert.ok(fading.elements.filter(belongsToNew).every(e => e.opacity === 100), '取消渐入后下一次 paint 恢复终值');
        settle(); repaint();

        lib.setSceneTheme(fading, 'light'); settle();
        const fadeWithDim = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false, appearIds: ids });
        tick(64); lib.setSceneTheme(fading, 'light'); tick(32);
        assert.ok(byId(fading, 'added').opacity > 0 && byId(fading, 'added').opacity < 100, '渐入期间调暗不提前写入终值');
        settle(); assert.equal(byId(fading, 'added').opacity, 100, '渐入和调暗并发后都到达终值'); fadeWithDim();

        const focusedFade = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false, appearIds: ids, focusOverride: ['added'] });
        settle();
        assert.equal(byId(fading, 'added').opacity, 100, '新增焦点恢复全亮');
        assert.equal(byId(fading, 'added-group').opacity, 100, '焦点所属组恢复全亮');
        assert.equal(byId(fading, 'added-edge').opacity, 100, '非焦点连线仍按调暗目标显示');
        focusedFade();

        const fadeDimOff = lib.renderStep(fading, liveAfter, 1, { animate: false, camera: false, appearIds: ids });
        tick(320); lib.setSceneTheme(fading, 'light'); tick(32);
        tick(64);
        settle(); assert.equal(byId(fading, 'added').opacity, 100); fadeDimOff();
        lib.setSceneTheme(fading, 'light'); settle();

        window.matchMedia = reduced;
        const noFade = lib.renderStep(fading, liveAfter, 1, { animate: true, camera: false, appearIds: ids });
        assert.ok(fading.elements.filter(belongsToNew).every(e => e.opacity === 100), 'reduced-motion 新元素直接到终值');
        assert.equal(frames.size, 0, 'reduced-motion 不渐入也不请求高亮帧');
        noFade(); lib.setSceneTheme(fading, 'light');

        let reduceDuringMotion = false;
        window.matchMedia = query => ({ get matches() { return query === '(prefers-reduced-motion: reduce)' && reduceDuringMotion; } });
        const changingPreference = makeApi();
        const dynamic = lib.renderStep(changingPreference, selection, 1, { animate: true, camera: true });
        lib.setSceneTheme(changingPreference, 'light');
        tick(16); tick(16); tick(64);
        assert.ok(frames.size && byId(changingPreference, 'c').opacity > 25, '设置更改前动画正在进行');
        reduceDuringMotion = true; tick(16);
        assert.equal(byId(changingPreference, 'c').opacity, 100, '运行中开启 reduced-motion 后调暗直接到位');
        assert.equal(hlStyle(changingPreference, 'a').strokeWidth, 4, '运行中开启 reduced-motion 后叠加层描边保持高亮');
        assert.equal(frames.size, 0, '运行中开启 reduced-motion 后镜头不再插值');
        dynamic(); lib.setSceneTheme(changingPreference, 'light');

        reduceDuringMotion = false;
        const changingPan = makeApi(); Object.assign(changingPan.state, { scrollX: -5000, scrollY: -5000 });
        const dynamicPan = lib.renderStep(changingPan, selection, 1, { animate: false, camera: true, panTo: ['b'] });
        tick(16); tick(16); tick(64); assert.ok(frames.size);
        reduceDuringMotion = true; tick(16);
        assert.equal(frames.size, 0, '运行中开启 reduced-motion 后平移直接到位');
        assert.equal(changingPan.state.zoom.value, 1); dynamicPan();

        reduceDuringMotion = false;
        const staged = makeApi(), stagedBase = lib.renderStep(staged, liveBefore, 1, { animate: false, camera: false });
        stagedBase();
        const previousFrameId = frameId; frameId = -1;
        const dynamicFade = lib.renderStep(staged, liveAfter, 1, { animate: false, camera: false, appearIds: ids });
        assert.ok(frames.has(0), '渐入允许 rAF 返回 0');
        lib.cancelCamera(staged);
        lib.setSceneTheme(staged, 'light');
        assert.ok(frames.has(0), '取消镜头和启动调暗不误取消编号为 0 的渐入');
        tick(64); assert.ok(byId(staged, 'added').opacity > 0 && byId(staged, 'added').opacity < 100);
        reduceDuringMotion = true; tick(16);
        assert.ok(staged.elements.filter(belongsToNew).every(e => e.opacity === 100), '运行中开启 reduced-motion 后渐入和调暗直接到终值');
        assert.equal(frames.size, 0); dynamicFade(); lib.setSceneTheme(staged, 'light');
        frameId = Math.max(frameId, previousFrameId);
      } finally {
        window.matchMedia = previousMatchMedia;
        if (performanceDescriptor) Object.defineProperty(globalThis, 'performance', performanceDescriptor);
      }
      console.log('通过：五种视口的步骤取景/首屏总览/点击平移，compact 大目标自动缩放避开卡片');
      console.log('通过：课程更新时保持真实播放器镜头');
      console.log('通过：触屏多帧、切图镜头记忆、reduced-motion 直达、快速切步接续、近似缩放只平移');
      console.log('通过：实时新增元素及标签渐入、调暗并发、节流、取消恢复和引用稳定');
    } finally { globalThis.requestAnimationFrame = raf; globalThis.cancelAnimationFrame = caf; lib.setViewInsets({}); }
    lib.renderStep(painted, l, 1, { diagramId: 'flow', animate: false })(); assert.ok(painted.elements.some(e => e.id === 'c'), '多图也是全图常显');
    lib.renderStep(painted, l, 2, { diagramId: 'flow', animate: false })(); assert.ok(painted.elements.some(e => e.id === 'c'));
    lib.renderStep(painted, l, 2, { diagramId: 'module', animate: false, focusOverride: ['c'] })();
    assert.ok(painted.elements.every(e => !e.customData?.dlHighlight && e.opacity === 100));
    const legacy = validateLesson({ ...empty, nodes: [{ id: 'later', label: '晚些引入', step: 2 }] });
    await lib.prepareLayout(legacy); lib.renderStep(painted, legacy, 1, { animate: false })(); assert.ok(painted.elements.some(e => e.id === 'later'), '单图保留现有全图常显');
    const withEmpty = applyOps(l, [{ op: 'add', diagram: { id: 'empty', title: '空图' } }]);
    await lib.prepareDiagramScenes(withEmpty); assert.deepEqual(lib.diagramElements(withEmpty, 'empty'), []);
    const sequence = validateLesson({ ...empty, layout: 'sequence', diagrams: defs, nodes: [{ id: 'actor', label: '参与者' }, { id: 'note', label: '独立说明', kind: 'note', diagram: 'flow' }] });
    await lib.prepareDiagramScenes(sequence);
    assert.ok(lib.diagramElements(sequence, 'flow').some(e => e.id === 'note' && Number.isFinite(e.x)), 'sequence 独立注释图不依赖另一图的参与者');
    const lifeline = lib.diagramElements(sequence, 'module').find(e => e.type === 'line');
    assert.equal(lifeline?.strokeStyle, 'dashed', '时序图生命线保留虚线');
    if (splitSession) {
      await lib.prepareDiagramScenes(splitSession.lesson);
      const timings = [];
      for (let i = 0; i < 10; i++) for (const d of splitSession.lesson.diagrams) {
        const started = performance.now();
        lib.renderStep(painted, splitSession.lesson, splitSession.lesson.steps.length, { diagramId: d.id, animate: false })();
        timings.push(performance.now() - started);
        const owners = elementDiagrams(splitSession.lesson);
        assert.ok(painted.elements.filter(e => owners.has(e.id)).every(e => owners.get(e.id) === d.id));
      }
      console.log(`f8b 缓存渲染（Node mock API，非浏览器按键计时）：max=${Math.max(...timings).toFixed(2)}ms，${timings.length} 次`);
    } else console.log(`跳过：f8b 缓存渲染 ${source}（缺少 fixture）`);
    console.log('通过：每图 ELK/routeFix 缓存与元素缓存独立；全图常显、空图、跨图无高亮/调暗、旧单图全显');
    console.log('test-diagrams OK');
  } finally {
    if (server.listening) await new Promise(ok => server.close(ok));
    await rm(temp, { recursive: true, force: true });
  }
}
