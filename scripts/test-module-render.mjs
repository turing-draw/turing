// 模块标签的纯内存场景测试；不启动浏览器，也不读写会话目录。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateLesson } from '../src/lib/lesson.mjs';

const app = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'dl-module-render-'));
try {
  const { rolldown } = await import('rolldown');
  const bundle = await rolldown({ input: 'module-render-entry', platform: 'browser',
    onwarn(w, warn) { if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w); },
    plugins: [{ name: 'module-render-test',
      resolveId(source) {
        if (source === 'module-render-entry') return source;
        if ((source.endsWith('?url') || source.endsWith('?worker'))) return '\0url-stub';
      },
      load(id) {
        if (id === '\0url-stub') return "export default ''";
        if (id.endsWith('.css')) return '';
        if (id === 'module-render-entry') return `export * from ${JSON.stringify(join(app, 'src/lib/toSkeleton.ts'))};\nexport * from ${JSON.stringify(join(app, 'src/lib/groupLayout.ts'))};\nexport * from ${JSON.stringify(join(app, 'src/lib/moduleChips.ts'))};`;
      },
    }],
  });
  const file = join(temp, 'renderer.mjs');
  try { await bundle.write({ file, format: 'esm', codeSplitting: false }); } finally { await bundle.close(); }

  // 固定随机源、时钟及文字测量，逐字节比较旧课程场景。
  Date.now = () => 1700000000000;
  let seed = 12345;
  Math.random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues(a) { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } } });
  globalThis.devicePixelRatio = 1; globalThis.Element = class {}; globalThis.Image = class {};
  globalThis.FontFace = class { status = 'loaded'; load() { return Promise.resolve(this); } };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { origin: 'http://localhost', href: 'http://localhost' }, navigator: globalThis.navigator, devicePixelRatio: 1, addEventListener() {},
  });
  const ctx = { measureText(t) { return { width: Array.from(t).length * 12, actualBoundingBoxAscent: 11, actualBoundingBoxDescent: 3 }; }, canvas: {}, font: '' };
  globalThis.document = { documentElement: { style: {} }, createElement() { return { style: {}, getContext() { return ctx; }, setAttribute() {}, appendChild() {}, remove() {} }; }, addEventListener() {}, querySelector() { return null; } };
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};

  // 跨图模块标签自 2026-11-10 起默认关闭；这里显式打开，继续检查其渲染与播放规则。
  globalThis.__dlModuleChips = true;
  const lib = await import(pathToFileURL(file).href);
  const lesson = validateLesson({ title: '模块归属', direction: 'TB',
    diagrams: [{ id: 'module', title: '模块图', kind: 'module' }, { id: 'flow', title: '链路图', kind: 'detail' }],
    nodes: [
      { id: 'ov-a', label: '【模块】调度\n第二行', shape: 'rectangle', color: 'blue', diagram: 'module' },
      { id: 'ov-b', label: '长长长长长长长长长长长长长长长', shape: 'ellipse', color: 'red', diagram: 'module' },
      { id: 'a', label: '第一个节点', shape: 'rectangle', diagram: 'flow' },
      { id: 'b', label: '第二个节点', shape: 'diamond', diagram: 'flow' },
      { id: 'c', label: '第三个节点', shape: 'ellipse', diagram: 'flow' },
    ],
    edges: [{ id: 'e', from: 'a', to: 'b', label: '请求', diagram: 'flow' }],
    groups: [
      { id: 'ov-g', label: '【模块】缓存', children: ['ov-a', 'ov-b'], color: 'yellow', diagram: 'module' },
      { id: 'outer', label: '外层标题', children: ['inner', 'c'], diagram: 'flow' },
      { id: 'inner', label: '内部标题', children: ['a', 'b'], style: 'dashed', diagram: 'flow' },
    ], steps: [],
  });
  const baseline = lib.toSkeleton(lesson, 'flow');
  const baselineHash = createHash('sha256').update(JSON.stringify(baseline)).digest('hex');
  // 2026-11-10：箭头改按来源模块上色并带 dlSemanticStroke；渲染期避让（overlapAvoid）把本例压在自己竖线上的「请求」标签左移 12px。基线随之更新。
  // 2026-11-13：连线 customData 新增 dlSemanticStyle（语义线型，只给演示动画）；去掉该字段后哈希仍是 8193c21b…，其余逐字节不变。
  assert.equal(baselineHash, '410e2fb31cf203eee4a85c64bd9323df7c539a232903957f9225a1caab7b2278', '没有 module 的旧课程与基线逐字节一致');
  assert.ok(baseline.every(element => !element.customData?.dlModuleChip));

  const assigned = structuredClone(lesson);
  assigned.groups.find(g => g.id === 'outer').module = 'ov-g';
  assigned.nodes.find(n => n.id === 'a').module = 'ov-g';
  assigned.nodes.find(n => n.id === 'b').module = 'ov-a';
  const chips = scene => scene.filter(element => element.customData?.dlModuleChip);
  const backgrounds = scene => chips(scene).filter(element => element.type === 'rectangle');
  const scene = lib.diagramElements(assigned, 'flow');
  const owner = id => backgrounds(scene).find(element => element.customData.dlOwner === id);
  assert.deepEqual(backgrounds(scene).map(element => [element.customData.dlOwner, element.customData.dlModuleTarget]),
    [['outer', 'ov-g'], ['inner', 'ov-g'], ['b', 'ov-a']], '分组继承，节点仅在与所在组不同时显示');
  assert.ok(!owner('a') && !owner('c'), '显式相同和继承的节点均不重复显示');
  assert.equal(owner('outer').backgroundColor, '#fff3bf', '组目标使用组色板');
  assert.equal(owner('b').backgroundColor, '#d0ebff', '节点目标使用节点色板');
  const labelFor = id => chips(scene).find(element => element.type === 'text' && element.customData.dlOwner === id);
  assert.equal(labelFor('outer').text, '▸ 缓存');
  assert.equal(labelFor('b').text, '▸ 调度', '去掉【…】前缀，只取第一行');
  assert.ok(chips(scene).every(element => element.customData.dlModuleTarget && element.customData.dlModuleName && element.customData.dlOwner));

  const oldScene = lib.diagramElements(lesson, 'flow');
  assert.equal(lib.layoutKey(assigned, 'flow'), lib.layoutKey(lesson, 'flow'), '归属不影响布局缓存 key');
  const stableGeometry = scene => scene.filter(element => ['a', 'b', 'c', 'e', 'outer', 'inner', 'outer_title', 'inner_title'].includes(element.id))
    .map(({ id, x, y, width, height, points }) => ({ id, x, y, width, height, points }));
  assert.deepEqual(stableGeometry(scene), stableGeometry(oldScene), '增加标签不改变已有节点、组及边的几何');
  assert.notStrictEqual(scene, oldScene, '归属改变时不复用旧场景');
  assert.strictEqual(lib.diagramElements(assigned, 'flow'), scene, '相同归属复用场景');

  const renamed = structuredClone(assigned);
  renamed.nodes.find(node => node.id === 'ov-a').label = '【入口】HTTP 服务\n不能显示第二行';
  assert.equal(lib.hasDiagramScene(renamed, 'flow'), false);
  const renamedScene = lib.diagramElements(renamed, 'flow');
  assert.notStrictEqual(renamedScene, scene, '另一张图目标改名后重建 chip');
  assert.equal(chips(renamedScene).find(element => element.type === 'text' && element.customData.dlOwner === 'b').text, '▸ HTTP 服务');
  assert.equal(lib.layoutKey(renamed, 'flow'), lib.layoutKey(assigned, 'flow'));
  const recolored = structuredClone(renamed);
  recolored.groups.find(group => group.id === 'ov-g').color = 'violet';
  const recoloredScene = lib.diagramElements(recolored, 'flow');
  assert.notStrictEqual(recoloredScene, renamedScene, '目标颜色变化后重建 chip');
  assert.equal(backgrounds(recoloredScene).find(element => element.customData.dlOwner === 'outer').backgroundColor, '#e5dbff');
  assert.equal(lib.layoutKey(recolored, 'flow'), lib.layoutKey(assigned, 'flow'));

  const extra = structuredClone(assigned);
  extra.nodes.find(node => node.id === 'ov-b').color = undefined;
  extra.nodes.push({ id: 'flat-node', label: '拍平子节点', shape: 'rectangle', diagram: 'flow', step: 1 },
    { id: 'solo', label: '独立节点', shape: 'rectangle', diagram: 'flow', module: 'ov-b', step: 1 });
  extra.groups.push({ id: 'flat-group', label: '单节点标题', diagram: 'flow', children: ['flat-node'], module: 'ov-b', step: 1 });
  const extraScene = lib.diagramElements(extra, 'flow');
  const flat = backgrounds(extraScene).find(element => element.customData.dlOwner === 'flat-group');
  const solo = backgrounds(extraScene).find(element => element.customData.dlOwner === 'solo');
  assert.ok(flat && solo);
  assert.ok(!backgrounds(extraScene).some(element => element.customData.dlOwner === 'flat-node'), '拍平组的节点继承后不重复显示');
  assert.equal(flat.backgroundColor, '#f1f3f5', '目标未填颜色时用灰色');
  assert.equal(chips(extraScene).find(element => element.type === 'text' && element.customData.dlOwner === 'solo').text,
    '▸ ' + '长'.repeat(14) + '…', '名称最多取 14 个字符并加省略号');
  const flatTitle = extraScene.find(element => element.type === 'text' && element.customData?.dlOwner === 'flat-group' && !element.customData?.dlModuleChip);
  assert.equal(extraScene.find(element => element.id === 'flat-group').customData.dlFlattened, true);
  assert.ok(flat.x >= flatTitle.x + flatTitle.width, '拍平组标签位于组标题右侧');
  assert.equal(flat.y + flat.height / 2, flatTitle.y + flatTitle.fontSize * flatTitle.lineHeight / 2, '拍平组标签与标题同一行');

  const overlap = (a, b) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  const nodeIds = new Set(extra.nodes.filter(node => node.diagram === 'flow').map(node => node.id));
  const obstacles = extraScene.filter(element => !element.customData?.dlModuleChip && (nodeIds.has(element.id) || element.type === 'text'));
  for (const background of backgrounds(extraScene)) {
    for (const obstacle of obstacles) assert.ok(!overlap(background, obstacle), `${background.customData.dlOwner} 的标签不覆盖 ${obstacle.id}`);
    for (const other of backgrounds(extraScene)) if (other !== background) assert.ok(!overlap(background, other), '标签不相互覆盖');
  }

  const withAwait = structuredClone(assigned);
  withAwait.groups.find(group => group.id === 'outer').parallel = { kind: 'loop' };
  withAwait.nodes.find(node => node.id === 'b').parallel = { kind: 'loop' };
  const awaitScene = lib.diagramElements(withAwait, 'flow');
  const awaitBoxes = awaitScene.filter(element => element.type === 'rectangle' && element.customData?.dlDecor && /_parallel_badge/.test(element.id));
  assert.equal(awaitBoxes.length, 2, '分组与节点同时有模块标签时都保留 await 角标');
  for (const box of awaitBoxes) for (const chip of chips(awaitScene)) {
    assert.ok(!overlap(box, chip), `await 角标不压住模块标签 ${chip.id}`);
  }
  for (const background of backgrounds(extraScene)) {
    const chipOwner = extraScene.find(element => element.id === background.customData.dlOwner);
    if (nodeIds.has(chipOwner.id)) {
      assert.ok(background.x >= chipOwner.x + chipOwner.width || background.x === chipOwner.x && background.y + background.height <= chipOwner.y,
        '节点标签位于右上角外侧，受阻时放到节点上方左对齐');
    } else {
      const title = extraScene.find(element => element.type === 'text' && element.customData?.dlOwner === chipOwner.id && !element.customData?.dlModuleChip);
      assert.ok(background.x >= title.x + title.width, '分组标签在标题右侧');
      assert.equal(background.y + background.height / 2, title.y + title.fontSize * title.lineHeight / 2, '分组标签与标题同一行');
    }
  }

  const overridden = structuredClone(assigned);
  overridden.groups.find(group => group.id === 'inner').module = 'ov-a';
  overridden.nodes.find(node => node.id === 'a').module = undefined;
  overridden.nodes.find(node => node.id === 'b').module = 'ov-g';
  assert.deepEqual(backgrounds(lib.diagramElements(overridden, 'flow')).map(element => [element.customData.dlOwner, element.customData.dlModuleTarget]),
    [['outer', 'ov-g'], ['inner', 'ov-a'], ['b', 'ov-g']], '子组覆盖时，节点继承最近的组');

  const dense = validateLesson({ title: '节点右侧受阻', direction: 'TB', diagrams: lesson.diagrams,
    nodes: [
      { id: 'dense-long', label: '长'.repeat(18), color: 'blue', diagram: 'module' },
      { id: 'dense-other', label: '其它模块', color: 'yellow', diagram: 'module' },
      { id: 'dense-left', label: '左节点', diagram: 'flow', module: 'dense-long' },
      { id: 'dense-right', label: '右节点', diagram: 'flow' },
    ], edges: [], groups: [{ id: 'dense-group', label: '相邻节点的标题', children: ['dense-left', 'dense-right'], diagram: 'flow', module: 'dense-other' }], steps: [] });
  const denseScene = lib.diagramElements(dense, 'flow');
  const left = denseScene.find(element => element.id === 'dense-left');
  const right = denseScene.find(element => element.id === 'dense-right');
  const leftChip = backgrounds(denseScene).find(element => element.customData.dlOwner === 'dense-left');
  assert.ok(left.x + left.width < right.x, '构造同行相邻节点');
  assert.ok(left.x + left.width + 6 + leftChip.width > right.x, '右侧首选位置会覆盖相邻节点');
  assert.equal(leftChip.x, left.x, '右侧受阻时标签在节点上方左对齐');
  assert.ok(leftChip.y + leftChip.height <= left.y);
  const denseObstacles = denseScene.filter(element => !element.customData?.dlModuleChip &&
    (element.id === 'dense-left' || element.id === 'dense-right' || element.type === 'text'));
  assert.ok(denseObstacles.every(element => !overlap(leftChip, element)), 'fallback 避开节点和标题');

  const deep = validateLesson({ title: '深层继承', direction: 'TB', diagrams: lesson.diagrams,
    nodes: [
      { id: 'deep-a', label: '模块甲', color: 'blue', diagram: 'module' },
      { id: 'deep-b', label: '模块乙', color: 'green', diagram: 'module' },
      { id: 'deep-node', label: '深层节点', diagram: 'flow' },
    ], edges: [], groups: [
      { id: 'deep-1', label: '一层', diagram: 'flow', children: ['deep-2'], module: 'deep-a' },
      { id: 'deep-2', label: '二层', diagram: 'flow', children: ['deep-3'] },
      { id: 'deep-3', label: '三层', diagram: 'flow', children: ['deep-4'], module: 'deep-b' },
      { id: 'deep-4', label: '四层', diagram: 'flow', children: ['deep-5'] },
      { id: 'deep-5', label: '五层', diagram: 'flow', children: ['deep-node'] },
    ], steps: [] });
  assert.deepEqual(backgrounds(lib.diagramElements(deep, 'flow')).map(element => [element.customData.dlOwner, element.customData.dlModuleTarget]),
    [['deep-1', 'deep-a'], ['deep-2', 'deep-a'], ['deep-3', 'deep-b'], ['deep-4', 'deep-b'], ['deep-5', 'deep-b']], '五层分组继承最近的归属并避免节点重复');

  await lib.prepareLayout(lesson, 'flow');
  assert.strictEqual(lib.cachedLayout(assigned, 'flow'), lib.cachedLayout(lesson, 'flow'), 'ELK 缓存按相同几何复用');
  const elkBefore = lib.diagramElements(lesson, 'flow'), elkAfter = lib.diagramElements(assigned, 'flow');
  assert.deepEqual(stableGeometry(elkBefore), stableGeometry(elkAfter), 'ELK 布局下归属不改变节点、分组和边的几何');

  // 画布夜间整体反相；验证所有色板的小字对比度。
  const rgb = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
  const dark = color => {
    const [r, g, b] = rgb(color).map(v => .93 - .86 * v);
    return [-.574 * r + 1.430 * g + .144 * b, .426 * r + .430 * g + .144 * b, .426 * r + 1.430 * g - .856 * b]
      .map(v => Math.min(1, Math.max(0, v)));
  };
  const luminance = cs => cs.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  for (const color of ['blue', 'violet', 'green', 'yellow', 'red', 'gray']) {
    const [text, background] = lib.moduleChipColors(color);
    for (const transform of [rgb, dark]) assert.ok(contrast(transform(text), transform(background)) >= 4.5, `${color} 模块标签的日夜文字对比度`);
  }
  assert.deepEqual(lib.moduleChipColors('toString'), lib.moduleChipColors('gray'), '原型属性不是色板名称');
  console.log(`通过：无 module 场景逐字节一致（SHA-256 ${baselineHash}）；继承、去重、拍平、颜色、位置、布局几何和场景缓存`);
} finally { await rm(temp, { recursive: true, force: true }); }
