// 直接检查分组色板及 Excalidraw 元素转换；只使用临时文件，不启动浏览器或服务。
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { validateLesson } from '../src/lib/lesson.mjs';
import { NEST_STEP, colors, deepenGroupTint, groupLook, groupNestingDepths } from '../src/lib/lineStyle.ts';

const rgb = color => {
  assert.match(color, /^#[\da-f]{6}$/i);
  return [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255);
};
const dark = color => {
  const [r, g, b] = rgb(color).map(v => .93 - .86 * v);
  return [
    -.574 * r + 1.430 * g + .144 * b,
    .426 * r + .430 * g + .144 * b,
    .426 * r + 1.430 * g - .856 * b,
  ].map(v => Math.min(1, Math.max(0, v)));
};
const luminance = cs => cs.map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
  .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };

for (const color of [...Object.keys(colors), undefined]) {
  let previous;
  for (let depth = 1; depth <= 5; depth++) {
    const look = groupLook({ style: depth % 2 ? 'dashed' : 'dotted', color }, 1, depth);
    assert.equal(look.strokeColor, 'transparent');
    assert.equal(look.strokeStyle, 'solid');
    if (previous) {
      assert.equal(look.backgroundColor, deepenGroupTint(previous, color, NEST_STEP));
      assert.ok(luminance(rgb(look.backgroundColor)) < luminance(rgb(previous)), `${color} 第 ${depth} 层日间应更深`);
      assert.ok(luminance(dark(look.backgroundColor)) > luminance(dark(previous)), `${color} 第 ${depth} 层夜间反相后应更亮`);
      for (const transform of [rgb, dark]) {
        assert.ok(contrast(transform(previous), transform(look.backgroundColor)) > 1.05, `${color} 第 ${depth} 层与上层应可分辨`);
      }
    }
    previous = look.backgroundColor;
  }
}

for (const [boxDepth, strokeColor, strokeWidth, backgroundColor] of [
  [1, '#dee2e6', 1, '#f8f9fa'], [2, '#ced4da', 2, '#f1f3f5'], [3, '#adb5bd', 2, '#e9ecef'],
]) {
  const outer = groupLook({}, boxDepth, 1);
  assert.deepEqual([outer.strokeColor, outer.strokeWidth, outer.backgroundColor], [strokeColor, strokeWidth, backgroundColor]);
  assert.equal(outer.strokeStyle, 'solid');
}
const rawBefore = globalThis.__dlRawLines;
try {
  globalThis.__dlRawLines = true;
  assert.equal(groupLook({ style: 'dashed', color: 'blue' }, 1, 1).strokeColor, 'transparent');
} finally {
  if (rawBefore === undefined) delete globalThis.__dlRawLines;
  else globalThis.__dlRawLines = rawBefore;
}

// 公共子组取最长的从根到组的路径，避免输入顺序影响深度。
const levels = groupNestingDepths([
  { id: 'leaf', children: ['n'] }, { id: 'branch', children: ['leaf'] },
  { id: 'root', children: ['leaf', 'branch'] },
]);
assert.deepEqual([...levels.entries()].sort(), [['branch', 2], ['leaf', 3], ['root', 1]]);

const app = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'dl-groups-'));
try {
  const bundle = await rolldown({ input: 'group-test-entry', platform: 'browser',
    onwarn(w, warn) { if (w.code !== 'MODULE_LEVEL_DIRECTIVE') warn(w); },
    plugins: [{ name: 'group-test',
      resolveId(source) {
        if (source === 'group-test-entry') return source;
        if ((source.endsWith('?url') || source.endsWith('?worker'))) return '\0url-stub';
        if (!source.startsWith('.') && !source.startsWith('/')) return this.resolve(source, join(app, 'src/main.tsx'), { skipSelf: true });
      },
      load(id) {
        if (id === '\0url-stub') return "export default ''";
        if (id.endsWith('.css')) return '';
        if (id === 'group-test-entry') return `export * from ${JSON.stringify(join(app, 'src/lib/toSkeleton.ts'))};\nexport * from ${JSON.stringify(join(app, 'src/lib/layout.ts'))};`;
      },
    }],
  });
  const output = join(temp, 'groups.mjs');
  try { await bundle.write({ file: output, format: 'esm', codeSplitting: false }); } finally { await bundle.close(); }

  globalThis.devicePixelRatio = 1; globalThis.Element = class {}; globalThis.Image = class {};
  globalThis.FontFace = class { status = 'loaded'; load() { return Promise.resolve(this); } };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { origin: 'http://localhost', href: 'http://localhost' }, navigator: globalThis.navigator, devicePixelRatio: 1, addEventListener() {},
  });
  const ctx = { measureText(t) { return { width: Array.from(t).length * 16, actualBoundingBoxAscent: 16, actualBoundingBoxDescent: 4 }; }, canvas: {}, font: '' };
  globalThis.document = { documentElement: { style: {} }, createElement() { return { style: {}, getContext() { return ctx; }, setAttribute() {}, appendChild() {}, remove() {} }; }, addEventListener() {}, querySelector() { return null; } };
  const lib = await import(pathToFileURL(output).href);
  const lesson = validateLesson({ title: '组分层', direction: 'TB',
    nodes: ['r', 'b', 'c', 'd', 'e', 'f', 'a', 'q'].map(id => ({ id, label: id })), edges: [], steps: [],
    groups: [
      { id: 'root', label: '进程', children: ['g1', 'r'], color: 'violet' },
      { id: 'g1', children: ['g2', 'b'], style: 'dashed', color: 'violet' },
      { id: 'g2', children: ['g3', 'c'], style: 'dotted', color: 'violet' },
      { id: 'g3', children: ['g4', 'd'], style: 'dashed', color: 'violet' },
      { id: 'g4', children: ['e', 'f'], style: 'dotted', color: 'violet' },
      { id: 'one-solid', label: '单节点模块', children: ['a'], color: 'blue' },
      { id: 'one-inner', label: '单节点线程', children: ['q'], style: 'dashed', color: 'green' },
    ],
  });
  const unchanged = JSON.stringify(lesson);
  await lib.prepareLayout(lesson);
  const positions = lib.layout(lesson), elements = lib.toSkeleton(lesson);
  const byId = id => {
    const found = elements.find(element => element.id === id);
    assert.ok(found, `缺少 ${id}`);
    return found;
  };
  for (const group of lesson.groups) {
    const el = byId(group.id), box = positions.groups[group.id];
    assert.deepEqual([el.x, el.y, el.width, el.height], [box.x, box.y, box.width, box.height], `${group.id} 保留布局几何`);
  }
  for (const node of lesson.nodes) {
    const el = byId(node.id), box = positions.nodes[node.id];
    assert.deepEqual([el.x, el.y, el.width, el.height], [box.x, box.y, box.width, box.height], `${node.id} 保留布局几何`);
  }
  const root = byId('root');
  assert.equal(root.strokeColor, colors.violet[0]);
  assert.equal(root.strokeWidth, 2);
  assert.equal(root.strokeStyle, 'solid');
  for (const [index, id] of ['g1', 'g2', 'g3', 'g4'].entries()) {
    const el = byId(id);
    assert.equal(el.strokeColor, 'transparent', `${id} 的透明描边必须经过 Excalidraw 转换`);
    assert.equal(el.backgroundColor, groupLook({ style: 'dashed', color: 'violet' }, 1, index + 2).backgroundColor);
    assert.equal(el.customData.dlInterior, true);
    assert.equal(el.customData.dlFlattened, false);
  }
  for (const id of ['one-solid', 'one-inner']) {
    const el = byId(id), group = lesson.groups.find(group => group.id === id), box = positions.groups[id];
    assert.equal(el.type, 'rectangle');
    assert.equal(el.strokeColor, 'transparent', `${id} 的透明描边必须经过 Excalidraw 转换`);
    assert.equal(el.backgroundColor, 'transparent', `${id} 的透明填充必须经过 Excalidraw 转换`);
    assert.equal(el.customData.dlFlattened, true);
    assert.deepEqual([el.x, el.y, el.width, el.height], [box.x, box.y, box.width, box.height]);
    const title = elements.find(element => element.type === 'text' && element.customData?.dlOwner === id);
    assert.ok(title, `${id} 仍应显示组标题`);
    assert.equal(title.text, group.label);
    assert.equal(title.fontSize, box.tsize - 2);
    assert.equal(title.strokeColor, colors[group.color][0]);
    assert.deepEqual([title.x, title.y], [box.x + box.pad, box.y + Math.max(4, Math.round((box.pad + box.titleH - box.tsize * 1.25) / 2))]);
    assert.ok(title.y < byId(group.children[0]).y, `${id} 的组名应在节点上方`);
  }
  assert.equal(JSON.stringify(lesson), unchanged, '生成场景不能改动会话数据');
  console.log('通过：组按实际嵌套层级着色、日夜相邻层级可辨、无描边及单节点组拍平');
} finally {
  await rm(temp, { recursive: true, force: true });
}
