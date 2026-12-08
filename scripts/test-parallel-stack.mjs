// Node-only: parallel metadata, actual scene geometry and player ownership.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { parallelInfo, parallelInferenceEnabled } from '../src/lib/parallel.ts';
import { validateLesson } from '../src/lib/lesson.mjs';
import { hitTest } from '../src/lib/canvasPick.ts';

const node = (id, label) => ({ id, label, shape: 'rectangle', step: 1 });
const group = (id, label, children) => ({ id, label, children, step: 1 });
const probe = { nodes: [
  node('media_pool', '默认 8 线程\n整个进程共享'),
  node('render_pool', 'renderer_num_workers 个线程\n默认 1'),
  node('mm_pool', '固定 1 个 worker'),
  node('work', '处理一个请求'),
  node('variable', 'renderer_num_workers 个线程'),
], edges: [], steps: [] };
for (const [label, kind, n, nLabel] of [
  ['【线程池】媒体解码线程池（进程级，默认 8 线程）', 'pool', 8, '8'],
  ['【线程池】渲染线程池 _executor（默认 1 线程）', 'pool', 1, '1'],
  ['【线程池】配色处理线程池 color_executor（固定 1 个）', 'pool', 1, '1'],
  ['【进程】API Server（主线程 = uvicorn 的 asyncio 事件循环）', 'loop', 1, '1'],
  ['事件循环（单线程，所有请求协程轮流跑）', 'loop', 1, '1'],
  ['【线程】输入线程', 'thread', 1, '1'],
  ['【线程】主线程', 'thread', 1, '1'],
  ['【线程】输出线程', 'thread', 1, '1'],
  ['输入 IO 线程', 'thread', 1, '1'],
  ['主线程（busy loop）', 'thread', 1, '1'],
]) assert.deepEqual(parallelInfo(probe, group('g', label, [])), { kind, n, nLabel }, label);
for (const [label, child, n, nLabel] of [
  ['媒体解码线程池 global_thread_pool', 'media_pool', 8, '8'],
  ['渲染线程池 _executor：模板 + 分词', 'render_pool', 1, '1'],
  ['配色处理线程池 color_executor', 'mm_pool', 1, '1'],
  ['渲染线程池', 'variable', null, 'renderer_num_workers'],
]) assert.deepEqual(parallelInfo(probe, group('g', label, [child, 'work'])), { kind: 'pool', n, nLabel }, label);
assert.deepEqual(parallelInfo(probe, group('g', '媒体解码线程池', ['media_pool', 'mm_pool'])), { kind: 'pool', n: null, nLabel: '?' }, '多个数量来源不猜测');
assert.deepEqual(parallelInfo(probe, group('g', '线程池 renderer_num_workers', [])), { kind: 'pool', n: null, nLabel: 'renderer_num_workers' });
assert.deepEqual(parallelInfo(probe, { ...group('g', '默认 8 线程的线程池', []), parallel: { kind: 'pool', n: 3, label: '并发度' } }), { kind: 'pool', n: 3, nLabel: '并发度' });
assert.deepEqual(parallelInfo(probe, { ...node('n', '普通节点'), parallel: { kind: 'loop' } }), { kind: 'loop', n: 1, nLabel: '1' });
assert.equal(parallelInfo(probe, node('n', '普通节点')), null);
const input = { title: '校验', nodes: [{ id: 'a', label: '普通', parallel: { kind: 'pool', n: 8 } }], edges: [], groups: [{ id: 'g', label: '组', children: ['a'], parallel: { kind: 'thread', label: '主线程' } }], steps: [] };
assert.deepEqual(validateLesson(input).nodes[0].parallel, { kind: 'pool', n: 8 });
assert.deepEqual(validateLesson(input).groups[0].parallel, { kind: 'thread', label: '主线程' });
for (const invalid of [null, [], {}, { kind: 'other' }, { kind: 'pool', n: 0 }, { kind: 'pool', n: 1.5 }, { kind: 'pool', n: '8' }, { kind: 'loop', label: '' }]) {
  const bad = structuredClone(input); bad.nodes[0].parallel = invalid;
  assert.equal(Object.hasOwn(validateLesson(bad).nodes[0], 'parallel'), false, '旧数据的非法字段静默丢弃');
  const badGroup = structuredClone(input); badGroup.groups[0].parallel = invalid;
  assert.equal(Object.hasOwn(validateLesson(badGroup).groups[0], 'parallel'), false, '旧分组的非法字段静默丢弃');
}

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'dl-parallel-'));
try {
  const bundle = await rolldown({ input: 'parallel-entry', platform: 'browser',
    onwarn(w, warn) { if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w); },
    plugins: [{ name: 'parallel-test',
      resolveId(source) { if (source === 'parallel-entry') return source; if ((source.endsWith('?url') || source.endsWith('?worker'))) return '\0url'; },
      load(id) {
        if (id === '\0url') return "export default ''";
        if (id.endsWith('.css')) return '';
        if (id === 'parallel-entry') return ['toSkeleton', 'groupLayout', 'player', 'parallelDecor'].map(name => `export * from ${JSON.stringify(join(root, `src/lib/${name}.ts`))};`).join('\n');
      },
    }],
  });
  const output = join(temp, 'render.mjs');
  try { await bundle.write({ file: output, format: 'esm', codeSplitting: false }); } finally { await bundle.close(); }
  globalThis.devicePixelRatio = 1; globalThis.Element = class {}; globalThis.Image = class {};
  globalThis.FontFace = class { status = 'loaded'; load() { return Promise.resolve(this); } };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { origin: 'http://localhost', href: 'http://localhost' }, navigator: globalThis.navigator, devicePixelRatio: 1, addEventListener() {},
    localStorage: { value: null, getItem() { return this.value; } },
    matchMedia() { return { matches: true }; },
  });
  const ctx = { measureText(t) { return { width: Array.from(t).length * 10, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 3 }; }, canvas: {}, font: '' };
  globalThis.document = { documentElement: { style: {} }, createElement() { return { style: {}, getContext() { return ctx; }, setAttribute() {}, appendChild() {}, remove() {} }; }, addEventListener() {}, querySelector() { return null; } };
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};
  const lib = await import(pathToFileURL(output).href);
  const synthetic = validateLesson({ title: '装饰', direction: 'TB',
    nodes: [node('media', '默认 8 线程'), node('another', '解码工作'), node('render', 'renderer_num_workers 个线程\n默认 1'), node('mm', '固定 1 个 worker'), node('event', '处理协程'), node('thread', '输入'), node('outside', '外部')],
    edges: [], groups: [
      { ...group('p8', '媒体解码线程池', ['media', 'another']), color: 'violet' },
      { ...group('p1', '渲染线程池', ['render']), color: 'violet' },
      { ...group('pmm', '多模态处理线程池', ['mm']), color: 'violet' },
      { ...group('loop', '事件循环', ['event']), color: 'gray' },
      { ...group('thr', '输入 IO 线程', ['thread']), color: 'yellow' },
    ], steps: [{ id: 1, title: '步骤', focus: ['outside'] }],
  });
  await lib.prepareLayout(synthetic);
  const scene = lib.toSkeleton(synthetic), decor = scene.filter(el => el.customData?.dlDecor);
  const owned = id => decor.filter(el => el.customData.dlParallelOf === id);
  const cards = id => owned(id).filter(el => /_parallel_card_/.test(el.id));
  const badge = id => owned(id).find(el => el.type === 'text' && /_parallel_badge_text/.test(el.id));
  assert.equal(badge('p8')?.text, '×8'); assert.equal(cards('p8').length, 4, '两张卡的可见底边和右边');
  assert.equal(badge('p1')?.text, '×1'); assert.equal(cards('p1').length, 0);
  assert.equal(badge('pmm')?.text, '×1'); assert.equal(cards('pmm').length, 0);
  assert.equal(owned('thr').length, 3);
  assert.equal(badge('loop')?.text, 'await', '旧课识别出的事件循环也显示 await');
  assert.equal(owned('loop').length, 4, '事件循环只有背景、两条暂停线和文字');
  assert.equal(new Set(scene.map(el => el.id)).size, scene.length, '全部元素 id 唯一');
  const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  const checkGeometry = (lesson, scene) => {
    const owners = new Map([...lesson.nodes, ...(lesson.groups || [])].map(item => [item.id, item]));
    const nodeIds = new Set(lesson.nodes.map(n => n.id));
    const nodes = scene.filter(el => nodeIds.has(el.id));
    const otherText = scene.filter(el => el.type === 'text' && !el.customData?.dlDecor);
    for (const el of scene.filter(el => el.customData?.dlDecor)) {
      const owner = owners.get(el.customData.dlParallelOf);
      assert.ok(owner && el.customData.dlOwner === owner.id && el.customData.step === owner.step, `${el.id} 归属和步骤`);
      assert.equal(el.strokeStyle, 'solid', `${el.id} 不能使用虚线`);
      if ('children' in owner && owner.parallel?.kind !== 'loop' && owner.id !== 'loop') {
        const box = scene.find(e => e.id === owner.id);
        assert.ok(el.x >= box.x - 1e-6 && el.y >= box.y - 1e-6 && el.x + el.width <= box.x + box.width + 1e-6 && el.y + el.height <= box.y + box.height + 1e-6, `${el.id} 在组内`);
      }
      for (const n of nodes) assert.ok(!overlap(el, n), `${el.id} 不压住节点 ${n.id}`);
      for (const text of otherText) assert.ok(!overlap(el, text), `${el.id} 不压住文字 ${text.id}: ${JSON.stringify([el.x, el.y, el.width, el.height, text.x, text.y, text.width, text.height])}`);
    }
  };
  checkGeometry(synthetic, scene);
  const old = structuredClone(synthetic); old.groups.forEach(g => { g.label = `普通组${g.id}`; });
  old.nodes.find(n => n.id === 'media').label = '普通说明';
  assert.ok(lib.toSkeleton(old).every(el => !el.customData?.dlDecor), '普通旧课程无装饰');
  const tagged = structuredClone(old); tagged.groups[0].parallel = { kind: 'pool', n: 8 };
  const plainScene = lib.toSkeleton(old), taggedScene = lib.toSkeleton(tagged);
  const geometry = s => s.filter(el => ['media', 'another', 'render', 'p8', 'p1'].includes(el.id)).map(({ id, x, y, width, height }) => ({ id, x, y, width, height }));
  assert.equal(lib.layoutKey(old), lib.layoutKey(tagged), '装饰元数据不改变布局缓存');
  assert.deepEqual(geometry(plainScene), geometry(taggedScene), '装饰不改变 ELK 节点和分组几何');
  assert.ok(taggedScene.some(el => el.customData?.dlParallelOf === 'p8'));
  const bothCounts = structuredClone(old);
  bothCounts.groups[0].parallel = { kind: 'pool', n: 8 };
  bothCounts.groups[1].parallel = { kind: 'pool', n: 1 };
  const countScene = lib.toSkeleton(bothCounts);
  assert.equal(countScene.find(el => el.customData?.dlParallelOf === 'p8' && el.type === 'text')?.text, '×8');
  assert.equal(countScene.find(el => el.customData?.dlParallelOf === 'p1' && el.type === 'text')?.text, '×1');
  const declaredLoop = structuredClone(old); declaredLoop.groups[0].parallel = { kind: 'loop' };
  const declaredLoopScene = lib.toSkeleton(declaredLoop);
  assert.equal(declaredLoopScene.find(el => el.customData?.dlParallelOf === 'p8' && el.type === 'text')?.text, 'await', '显式分组 loop 显示角标');
  const loopNode = structuredClone(old); loopNode.nodes.find(n => n.id === 'outside').parallel = { kind: 'loop' };
  const loopNodeScene = lib.toSkeleton(loopNode);
  assert.equal(loopNodeScene.find(el => el.customData?.dlParallelOf === 'outside' && el.type === 'text')?.text, 'await', '显式节点 loop 显示角标');
  checkGeometry(declaredLoop, declaredLoopScene);
  checkGeometry(loopNode, loopNodeScene);
  const variable = structuredClone(old); variable.groups[0].parallel = { kind: 'pool', n: 8, label: 'renderer_num_workers' };
  variable.nodes.find(n => n.id === 'media').label = '这个比较宽的线程池节点能够容纳完整数量标签';
  const variableScene = lib.toSkeleton(variable);
  assert.equal(variableScene.find(el => el.customData?.dlParallelOf === 'p8' && el.type === 'text')?.text, '×renderer_num_workers');
  assert.ok(variableScene.some(el => el.customData?.dlParallelOf === 'p8' && el.type === 'rectangle' && /_parallel_badge/.test(el.id)), '长文字使用圆角背景，避免文字伸出椭圆');
  const explicitNode = structuredClone(old); explicitNode.nodes.find(n => n.id === 'outside').parallel = { kind: 'pool', n: 1 };
  assert.ok(lib.toSkeleton(explicitNode).some(el => el.customData?.dlParallelOf === 'outside' && el.type === 'text' && el.text === '×1'));
  const inferredNode = structuredClone(old); inferredNode.nodes.find(n => n.id === 'outside').label = '媒体线程池（默认 8 线程）';
  assert.ok(lib.toSkeleton(inferredNode).some(el => el.customData?.dlParallelOf === 'outside' && el.type === 'text' && el.text === '×8'), '独立节点也按标题推断');
  const proseNode = structuredClone(old); proseNode.nodes.find(n => n.id === 'outside').label = '入口函数\n等待线程池结果';
  assert.ok(!lib.toSkeleton(proseNode).some(el => el.customData?.dlParallelOf === 'outside'), '说明行提及线程池不等于节点就是线程池');
  const noteNode = structuredClone(old); Object.assign(noteNode.nodes.find(n => n.id === 'outside'), { label: '线程池的说明', kind: 'note' });
  assert.ok(!lib.toSkeleton(noteNode).some(el => el.customData?.dlParallelOf === 'outside'), '图例和注释不会自动变成线程池');
  noteNode.nodes.find(n => n.id === 'outside').parallel = { kind: 'pool', n: 1 };
  assert.ok(lib.toSkeleton(noteNode).some(el => el.customData?.dlParallelOf === 'outside'), '显式字段覆盖注释的自动识别规则');
  assert.ok(!scene.some(el => el.customData?.dlParallelOf === 'media'), '线程池数量说明不再另画成单线程');

  const inferredScene = lib.diagramElements(synthetic, 'main');
  assert.ok(inferredScene.some(el => el.customData?.dlParallelOf === 'p8'), '旧课默认启用推断');
  window.location.search = '?parallelInfer=0';
  assert.equal(parallelInferenceEnabled(synthetic), false);
  const urlDisabled = lib.diagramElements(synthetic, 'main');
  assert.ok(!urlDisabled.some(el => el.customData?.dlDecor), 'URL 可关闭推断，场景缓存同步更新');
  assert.notStrictEqual(inferredScene, urlDisabled);
  assert.ok(lib.toSkeleton(tagged).some(el => el.customData?.dlParallelOf === 'p8'), '关闭推断不影响显式字段');
  assert.ok(lib.toSkeleton(declaredLoop).some(el => el.customData?.dlParallelOf === 'p8' && el.type === 'text' && el.text === 'await'), '关闭推断不影响显式 loop');
  window.location.search = '';
  window.localStorage.value = '0';
  assert.equal(parallelInferenceEnabled(synthetic), false);
  assert.ok(!lib.diagramElements(synthetic, 'main').some(el => el.customData?.dlDecor), 'localStorage 可关闭推断');
  window.localStorage.value = '1';
  assert.ok(lib.diagramElements(synthetic, 'main').some(el => el.customData?.dlParallelOf === 'p8'), '恢复开关后重新生成场景');
  window.localStorage.getItem = () => { throw new Error('storage disabled'); };
  assert.equal(parallelInferenceEnabled(synthetic), true, '存储不可用时默认开启');
  window.localStorage.getItem = function () { return this.value; };

  const multiLegacy = validateLesson({ ...synthetic, diagrams: [{ id: 'flow', title: '链路图' }, { id: 'other', title: '模块图' }],
    nodes: [...synthetic.nodes.map(n => ({ ...n, diagram: 'flow' })), { ...node('other_node', '模块'), diagram: 'other' }],
    groups: synthetic.groups.map(g => ({ ...g, diagram: 'flow' })) });
  const multiDeclared = structuredClone(multiLegacy);
  multiDeclared.nodes.find(n => n.id === 'other_node').parallel = { kind: 'thread' };
  assert.ok(lib.diagramElements(multiLegacy, 'flow').some(el => el.customData?.dlParallelOf === 'p8'));
  assert.ok(!lib.diagramElements(multiDeclared, 'flow').some(el => el.customData?.dlDecor), '另一张图有字段时本图也不推断，不能复用旧场景');

  // Start from real Excalidraw elements and route a polyline through a pool.
  const wired = validateLesson({ title: '穿过线程池的折线', nodes: [
    node('entry', '请求入口'), node('worker', '线程池里的工作节点'), node('peer', '线程池另一个工作节点'), node('exit', '请求出口'),
  ], edges: [{ id: 'wire', from: 'entry', to: 'exit', step: 1 }],
  groups: [{ ...group('pool', '线程池', ['worker', 'peer']), color: 'violet', parallel: { kind: 'pool', n: 8 } }], steps: [] });
  await lib.prepareLayout(wired);
  const actual = lib.toSkeleton(wired).filter(el => !el.customData?.dlDecor);
  const sourceArrow = actual.find(el => el.id === 'wire');
  const originalGroup = actual.find(el => el.id === 'pool');
  const base = actual.filter(el => el.id !== 'wire').map(el => el.id === 'pool' ? { ...el, width: el.width + 280, height: el.height + 180 } : el);
  const boundary = base.find(el => el.id === 'pool');
  let nextId = 0;
  const render = (elements, lesson = wired) => {
    const marks = lib.parallelDecor(lesson, elements, name => `${name}_${nextId++}`, false);
    return [...elements, ...marks.back, ...marks.front];
  };
  const loopWired = structuredClone(wired);
  loopWired.groups[0].parallel = { kind: 'loop' };
  const loopBadge = (scene, owner) => scene.find(el => el.type === 'rectangle'
    && el.customData?.dlParallelOf === owner && /_parallel_badge(?:_|$)/.test(el.id));
  const checkLoop = (scene, owner) => {
    const marks = scene.filter(el => el.customData?.dlParallelOf === owner);
    const box = loopBadge(scene, owner);
    assert.ok(box, `${owner} 必须画 await 角标背景`);
    assert.equal(marks.length, 4, `${owner} 只画背景、两条暂停线和文字`);
    assert.deepEqual(marks.map(el => el.type).sort(), ['rectangle', 'rectangle', 'rectangle', 'text']);
    assert.equal(marks.find(el => el.type === 'text')?.text, 'await');
    for (const el of marks) {
      assert.equal(el.customData.dlOwner, owner, '角标继承所属元素');
      assert.equal(el.strokeStyle, 'solid', '角标不使用虚线');
      assert.ok(el.x >= box.x && el.y >= box.y && el.x + el.width <= box.x + box.width
        && el.y + el.height <= box.y + box.height, `${el.id} 在角标底色内`);
    }
    const nodeIds = new Set(loopWired.nodes.map(node => node.id));
    const obstacles = scene.filter(el => !el.customData?.dlDecor && (el.type === 'text' || nodeIds.has(el.id)));
    for (const obstacle of obstacles) assert.ok(!overlap(box, obstacle), `${owner} 的角标不能压住文字或节点 ${obstacle.id}`);
    for (const other of scene.filter(el => el.customData?.dlDecor && el.customData?.dlParallelOf !== owner && el.type === 'rectangle')) {
      assert.ok(!overlap(box, other), `${owner} 的角标不能压住 ${other.id}`);
    }
    for (const line of scene.filter(el => !el.customData?.dlDecor && (el.type === 'arrow' || el.type === 'line'))) {
      const xs = line.points.map(p => line.x + p[0]), ys = line.points.map(p => line.y + p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const points = line.points.map(([x, y]) => ({
        x: cx + (line.x + x - cx) * Math.cos(line.angle) - (line.y + y - cy) * Math.sin(line.angle),
        y: cy + (line.x + x - cx) * Math.sin(line.angle) + (line.y + y - cy) * Math.cos(line.angle),
      }));
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], pad = line.strokeWidth / 2 + 4;
        const bounds = { x: Math.min(a.x, b.x) - pad, y: Math.min(a.y, b.y) - pad,
          width: Math.abs(a.x - b.x) + 2 * pad, height: Math.abs(a.y - b.y) + 2 * pad };
        assert.ok(!overlap(box, bounds), `${owner} 的角标包围盒不能压住连线 ${line.id} 第 ${i} 段的包围盒`);
      }
    }
    return box;
  };
  const initialLoop = render(base, loopWired);
  const firstLoopBox = checkLoop(initialLoop, 'pool');
  const crossingLoop = { ...sourceArrow, id: 'loop_crossing', x: boundary.x - 20, y: firstLoopBox.y + firstLoopBox.height / 2,
    width: boundary.width + 40, height: 0, angle: 0, points: [[0, 0], [boundary.width + 40, 0]] };
  const movedLoopBox = checkLoop(render([...base, crossingLoop], loopWired), 'pool');
  assert.notDeepEqual([movedLoopBox.x, movedLoopBox.y], [firstLoopBox.x, firstLoopBox.y], '连线挡住角标时换位置');
  const titleElement = base.find(el => el.type === 'text' && el.customData?.dlOwner === 'pool');
  const crowdedText = { ...titleElement, id: 'crowded_text', x: boundary.x, y: boundary.y,
    width: boundary.width, height: boundary.height, customData: {} };
  const outsideLoopBox = checkLoop(render([...base, crowdedText], loopWired), 'pool');
  assert.ok(!overlap(outsideLoopBox, boundary), '组内没有空间时仍在组外画角标');
  const bothLoops = structuredClone(loopWired);
  bothLoops.nodes.find(node => node.id === 'worker').parallel = { kind: 'loop' };
  const bothLoopScene = render(base, bothLoops);
  checkLoop(bothLoopScene, 'pool');
  checkLoop(bothLoopScene, 'worker');

  // A large parent must not pull a blocked node's badge to a remote corner.
  const nodeOnly = structuredClone(wired);
  delete nodeOnly.groups[0].parallel;
  nodeOnly.nodes.find(node => node.id === 'worker').parallel = { kind: 'loop' };
  const nodeX = boundary.x + 100, nodeY = boundary.y + 150;
  const largeGroup = base.map(el => el.id === 'pool' ? { ...el, width: 1000, height: 500 }
    : el.id === 'worker' ? { ...el, x: nodeX, y: nodeY } : el);
  const targetNode = largeGroup.find(el => el.id === 'worker');
  const blocker = (id, x, y, width, height) => ({ ...titleElement, id, x, y, width, height, customData: {} });
  const nearbyBlocks = [
    blocker('blocked_above', nodeX - 100, nodeY - 50, targetNode.width + 200, 50),
    blocker('blocked_left', nodeX - 100, nodeY, 100, targetNode.height),
    blocker('blocked_right', nodeX + targetNode.width, nodeY, 100, targetNode.height),
  ];
  const nearbyScene = render([...largeGroup, ...nearbyBlocks], nodeOnly);
  const nearbyBadge = checkLoop(nearbyScene, 'worker');
  const dx = Math.max(nodeX - nearbyBadge.x - nearbyBadge.width, nearbyBadge.x - nodeX - targetNode.width, 0);
  const dy = Math.max(nodeY - nearbyBadge.y - nearbyBadge.height, nearbyBadge.y - nodeY - targetNode.height, 0);
  assert.ok(Math.hypot(dx, dy) < 70, `大分组内角标必须靠近节点，实际距离 ${Math.hypot(dx, dy)}`);
  const sealedArea = blocker('blocked_local_area', nodeX - 120, nodeY - 100, targetNode.width + 240, targetNode.height + 200);
  const sweptBadge = checkLoop(render([...largeGroup, sealedArea], nodeOnly), 'worker');
  const sweepX = Math.max(nodeX - sweptBadge.x - sweptBadge.width, sweptBadge.x - nodeX - targetNode.width, 0);
  const sweepY = Math.max(nodeY - sweptBadge.y - sweptBadge.height, sweptBadge.y - nodeY - targetNode.height, 0);
  assert.ok(Math.hypot(sweepX, sweepY) < 200, '节点周围都被挡住时继续向附近搜索');

  const unobstructed = render(base);
  const originalBadge = unobstructed.find(el => el.customData?.dlParallelOf === 'pool' && el.type === 'ellipse');
  const originalCards = unobstructed.filter(el => /_parallel_card_/.test(el.id));
  assert.ok(originalBadge && originalCards.length === 4, '穿线前线程池有徽标和两层卡边');
  const length = boundary.width + 40;
  const horizontal = { ...sourceArrow, x: boundary.x - 20, y: originalBadge.y + originalBadge.height / 2,
    width: length, height: 0, angle: 0, points: [[0, 0], [length, 0]] };
  const rerouted = render([...base, horizontal]);
  const movedBadge = rerouted.find(el => el.customData?.dlParallelOf === 'pool' && el.type === 'ellipse');
  assert.ok(movedBadge, '首选位置有连线时继续尝试其他位置');
  assert.notDeepEqual([movedBadge.x, movedBadge.y], [originalBadge.x, originalBadge.y]);

  const card = originalCards[0];
  const vertical = { ...sourceArrow, id: 'wire_cards', x: card.x + card.width / 2, y: boundary.y - 10,
    width: 0, height: boundary.height + 20, angle: 0, points: [[0, 0], [0, boundary.height + 20]] };
  const shiftedCards = render([...base, vertical]).filter(el => /_parallel_card_/.test(el.id));
  assert.equal(shiftedCards.length, 4, '首选卡边被线挡住时尝试其他方向');
  assert.notEqual(shiftedCards[0].x, card.x);
  const target = base.find(el => el.id === 'worker');
  const verticalLeft = { ...vertical, id: 'wire_cards_left', x: target.x - 7 };
  const noCards = render([...base, vertical, verticalLeft]);
  assert.equal(noCards.filter(el => /_parallel_card_/.test(el.id)).length, 0, '各方向卡边都与线相撞时不画卡边');
  assert.ok(noCards.some(el => el.customData?.dlParallelOf === 'pool' && el.type === 'ellipse'), '卡边放不下时仍保留徽标');
  assert.equal(noCards.filter(el => el.customData?.dlParallelOf === 'pool').length, 2, '卡边放不下时只画徽标和文字');

  const threadLesson = structuredClone(wired); threadLesson.groups[0].parallel = { kind: 'thread' };
  const threadBefore = render(base, threadLesson).filter(el => el.customData?.dlDecor);
  assert.equal(threadBefore.length, 3);
  const threadWire = { ...horizontal, id: 'wire_icon', y: threadBefore[1].y };
  const threadAfter = render([...base, threadWire], threadLesson).filter(el => el.customData?.dlDecor);
  assert.equal(threadAfter.length, 3, '线程图标被线挡住时尝试其他位置');
  assert.notDeepEqual([threadAfter[0].x, threadAfter[0].y], [threadBefore[0].x, threadBefore[0].y]);

  // Independent segment-vs-rectangle test, including a bent line with negative coordinates.
  const bent = { ...sourceArrow, id: 'wire_bent', type: 'line', x: boundary.x + boundary.width + 20,
    y: boundary.y + boundary.height / 2, width: boundary.width + 40, height: 75, angle: 0,
    points: [[0, 0], [-boundary.width / 2, -75], [-boundary.width - 40, 0]] };
  const crowded = render([...base, horizontal, vertical, verticalLeft, bent]);
  checkGeometry(wired, crowded);
  const sign = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const intersect = (a, b, c, d) => {
    const abC = sign(a, b, c), abD = sign(a, b, d), cdA = sign(c, d, a), cdB = sign(c, d, b);
    const bbox = (a1, a2, b1, b2) => Math.min(a1, a2) <= Math.max(b1, b2) && Math.max(a1, a2) >= Math.min(b1, b2);
    return abC * abD <= 0 && cdA * cdB <= 0 && bbox(a.x, b.x, c.x, d.x) && bbox(a.y, b.y, c.y, d.y);
  };
  const segmentHits = (el, line, a, b) => {
    const pad = line.strokeWidth / 2 + 3;
    const x1 = el.x - pad, y1 = el.y - pad, x2 = el.x + el.width + pad, y2 = el.y + el.height + pad;
    const vertices = [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
    const within = p => p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2;
    return within(a) || within(b) || vertices.some((p, i) => intersect(a, b, p, vertices[(i + 1) % 4]));
  };
  const checkLines = scene => {
    const marks = scene.filter(el => el.customData?.dlDecor);
    const lines = scene.filter(el => !el.customData?.dlDecor && (el.type === 'arrow' || el.type === 'line'));
    assert.ok(marks.length && lines.length, '避线测试需要实际的装饰和连线');
    for (const el of marks) for (const line of lines) {
      const xs = line.points.map(p => line.x + p[0]), ys = line.points.map(p => line.y + p[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      const points = line.points.map(([x, y]) => ({
        x: cx + (line.x + x - cx) * Math.cos(line.angle) - (line.y + y - cy) * Math.sin(line.angle),
        y: cy + (line.x + x - cx) * Math.sin(line.angle) + (line.y + y - cy) * Math.cos(line.angle),
      }));
      for (let i = 1; i < points.length; i++) {
        assert.ok(!segmentHits(el, line, points[i - 1], points[i]), `${el.id} 不能压住连线 ${line.id} 的第 ${i} 段`);
      }
    }
  };
  for (const wiredScene of [lib.toSkeleton(wired), rerouted, render([...base, vertical]), noCards, crowded]) {
    checkGeometry(wired, wiredScene);
    checkLines(wiredScene);
  }
  const rotated = { ...horizontal, id: 'wire_rotated', angle: Math.PI / 2,
    x: originalBadge.x + originalBadge.width / 2 - length / 2, y: originalBadge.y + originalBadge.height / 2 };
  const rotatedScene = render([...base, rotated]);
  const rotatedBadge = rotatedScene.find(el => el.customData?.dlParallelOf === 'pool' && el.type === 'ellipse');
  assert.ok(rotatedBadge, '旋转连线挡住首选位置时仍可寻找备用位置');
  assert.notDeepEqual([rotatedBadge.x, rotatedBadge.y], [originalBadge.x, originalBadge.y]);
  checkGeometry(wired, rotatedScene);
  checkLines(rotatedScene);
  for (const el of threadAfter) {
    const [a, b] = threadWire.points.map(([x, y]) => ({ x: threadWire.x + x, y: threadWire.y + y }));
    assert.ok(!segmentHits(el, threadWire, a, b), '备用线程图标不能压住连线');
  }
  const blocked = render([...base, { ...horizontal, strokeWidth: 2000 }]);
  assert.ok(!blocked.some(el => el.customData?.dlDecor), '所有候选位置都被线遮住时不画装饰');
  assert.ok(originalGroup && sourceArrow, '输入包含实际分组与连线');

  const ids = new Set(['owner', 'node']);
  const testHit = [{ id: 'node', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
    { id: 'decor', type: 'text', x: 10, y: 10, width: 60, height: 20, customData: { dlDecor: true, dlOwner: 'owner' } }];
  assert.equal(hitTest(testHit, 20, 20, 1, ids), 'node', '装饰文字不截获下面的节点');
  assert.equal(hitTest(testHit.slice(1), 20, 20, 1, ids), null, '空白上的装饰不产生独立点击');

  const api = { elements: [], state: { width: 1000, height: 800, zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    getSceneElements() { return this.elements; }, getAppState() { return this.state; },
    updateScene(change) { if (change.elements) this.elements = change.elements; if (change.appState) Object.assign(this.state, change.appState); },
  };
  let stop = lib.renderStep(api, synthetic, 1, { animate: false, focusOverride: ['outside'] });
  lib.setSceneTheme(api, 'light');
  assert.ok(api.elements.filter(el => el.customData?.dlParallelOf === 'p8').every(el => el.opacity === 100), '非焦点组的装饰不再调暗');
  assert.equal(api.elements.filter(el => el.customData?.dlParallelOf === 'loop' && el.opacity === 100).length, 4, '事件循环角标不再调暗');
  stop();
  stop = lib.renderStep(api, synthetic, 1, { animate: false, focusOverride: ['loop'] });
  assert.equal(api.elements.filter(el => el.customData?.dlParallelOf === 'loop' && el.opacity === 100).length, 4, '事件循环角标随所属组全亮');
  stop();
  stop = lib.renderStep(api, synthetic, 1, { animate: false, focusOverride: ['p8'] });
  assert.ok(api.elements.filter(el => el.customData?.dlParallelOf === 'p8').every(el => el.opacity === 100), '焦点组的装饰随组全亮');
  stop(); lib.setSceneTheme(api, 'light');

  console.log('通过：并行识别、字段校验、堆叠与徽标、场景避让、布局不变、点击穿透；无调暗');
} finally { await rm(temp, { recursive: true, force: true }); }
