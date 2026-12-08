import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import postcss from 'postcss';
import { rolldown } from 'rolldown';
import { compactDiagramLabels, validateLesson, checkDiagrams } from '../src/lib/lesson.mjs';
import { cameraForHistory, liveAppearIds } from '../src/lib/live-session.mjs';

const currentCamera = { scrollX: 10, scrollY: 20, zoom: { value: 0.8 } };
const targetCamera = { scrollX: 200, scrollY: 300, zoom: { value: 0.5 } };
assert.strictEqual(cameraForHistory('b', currentCamera, { diagram: 'b', camera: targetCamera }), targetCamera, '快速离开时记住镜头目标');
assert.equal(cameraForHistory('b', currentCamera, { diagram: 'b', camera: null }), null, '总览目标尚未算出时不记中途位置');
assert.strictEqual(cameraForHistory('a', currentCamera, { diagram: 'b', camera: targetCamera }), currentCamera, '其他图使用当前实际镜头');

const previous = {
  nodes: [{ id: 'n0' }], edges: [{ id: 'e0' }], groups: [{ id: 'g0' }],
};
const next = {
  nodes: [{ id: 'n0', label: '已有节点改名' }, { id: 'n1' }],
  edges: [{ id: 'e0' }, { id: 'e1' }], groups: [{ id: 'g0' }, { id: 'g1' }],
};
const sameSession = { previousSessionId: 'a', sessionId: 'a', renderedSessionId: 'a' };
const switched = { previousSessionId: 'a', sessionId: 'b', renderedSessionId: 'a' };
const notYetPainted = { previousSessionId: 'b', sessionId: 'b', renderedSessionId: 'a' };
assert.equal(liveAppearIds(null, next, sameSession), undefined, '首屏不做渐入');
assert.equal(liveAppearIds(previous, next, switched, new Set(['n0'])), undefined, '换会话不沿用新增 ID');
assert.equal(liveAppearIds(previous, next, notYetPainted), undefined, '新会话首次绘制前再次更新也不渐入');
assert.deepEqual([...liveAppearIds(previous, next, { ...notYetPainted, renderedSessionId: 'b' })], ['n1', 'e1', 'g1'], '新会话绘制之后才渐入后续新增元素');
assert.deepEqual([...liveAppearIds(previous, next, sameSession)], ['n1', 'e1', 'g1'], '只选新节点、边和组');
assert.equal(liveAppearIds(previous, previous, sameSession), undefined, '没有新增元素时不启动渐入');
const newest = {
  nodes: [{ id: 'n0' }, { id: 'n2' }], edges: [{ id: 'e0' }, { id: 'e1' }], groups: [{ id: 'g0' }, { id: 'g1' }],
};
assert.deepEqual([...liveAppearIds(next, newest, sameSession, new Set(['n1', 'e1', 'g1']))], ['e1', 'g1', 'n2'],
  '连续推送保留尚未绘制的新增项，丢弃已删除项');

assert.deepEqual(compactDiagramLabels([
  { kind: 'module' }, { kind: 'module' }, { kind: 'detail' }, {}, { kind: 'unknown' },
]), ['模块图 1', '模块图 2', '链路图', '图4', '图5'], '同类编号、缺省和未知种类');
assert.deepEqual(compactDiagramLabels([
  { kind: 'detail', short: '  请求   路径  ' }, { kind: 'detail', short: '回包' },
  { short: '服务' }, { kind: 'unknown' }, { kind: 'unknown' },
]), ['请求 路径 1', '回包 2', '服务', '图4', '图5'], '优先短标签；未知种类按图序号回退');
const lesson = validateLesson({ title: '短名', nodes: [], edges: [], steps: [],
  diagrams: [{ id: 'module', title: '模块结构', kind: 'module', short: '服务结构' }],
});
assert.equal(lesson.diagrams[0].short, '服务结构', '校验课程后保留 short 字段');
const unknownKind = { title: '旧课程', nodes: [], edges: [], steps: [], diagrams: [
  { id: 'a', title: '旧类型', kind: 'other' }, { id: 'b', title: '没有类型' },
] };
const readable = validateLesson(unknownKind);
assert.deepEqual(compactDiagramLabels(readable.diagrams), ['图1', '图2'], '未知类型的旧课程可以显示序号');
assert.equal(unknownKind.diagrams[0].kind, 'other', '宽松读取不修改输入');
assert.throws(() => checkDiagrams(unknownKind), /kind/, '写入入口仍严格检查种类');

// 服务端渲染真实组件，验证切换阈值和完整标题的无障碍属性，不启动浏览器。
const require = createRequire(import.meta.url);
const reactModules = new Map(['react', 'react/jsx-runtime'].map(name => [name, pathToFileURL(require.resolve(name)).href]));
const bundle = await rolldown({
  input: 'i18n-tabs-test', platform: 'node',
  plugins: [{ name: 'shared-react', resolveId(source) {
    if (source === 'i18n-tabs-test') return source;
    const id = reactModules.get(source);
    if (id) return { id, external: true };
  }, load(id) {
    if (id === 'i18n-tabs-test') return `export { DiagramTabs } from ${JSON.stringify(fileURLToPath(new URL('../src/lib/DiagramTabs.tsx', import.meta.url)))}; export { I18nProvider } from ${JSON.stringify(fileURLToPath(new URL('../src/lib/i18n.tsx', import.meta.url)))};`;
  } }],
});
let DiagramTabs, I18nProvider;
try {
  const result = await bundle.generate({ format: 'esm', codeSplitting: false });
  const code = result.output.find(entry => entry.type === 'chunk').code;
  ({ DiagramTabs, I18nProvider } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`));
} finally { await bundle.close(); }
const tabDiagrams = [
  { id: 'module', title: '模块结构', kind: 'module' },
  { id: 'flow', title: '请求入队链路', kind: 'detail' },
  { id: 'd3', title: '图三' }, { id: 'd4', title: '图四' }, { id: 'd5', title: '图五' },
];
const markup = (diagrams, narrow, locale = 'zh') => renderToStaticMarkup(React.createElement(I18nProvider, { initialLocale: locale }, React.createElement(DiagramTabs, {
  diagrams, diagram: 'module', narrow, onSelect() {},
})));
const english = markup(tabDiagrams.slice(0, 2), true, 'en');
assert.ok(english.includes('>Module map</span>') && english.includes('>Flow</span>'));
assert.ok(english.includes('aria-label="Diagrams"') && english.includes(tabDiagrams[0].title), 'localized product labels preserve authored diagram titles');
const twoMobile = markup(tabDiagrams.slice(0, 2), true);
assert.equal((twoMobile.match(/role="tab"/g) || []).length, 2);
assert.ok(!twoMobile.includes('<select'));
for (const d of tabDiagrams.slice(0, 2)) {
  assert.ok(twoMobile.includes(`title="${d.title}"`) && twoMobile.includes(`aria-label="${d.title}"`), '完整标题可供提示和屏幕阅读器使用');
}
assert.ok(twoMobile.includes('>模块图</span>') && twoMobile.includes('>链路图</span>'));
assert.equal((markup(tabDiagrams.slice(0, 4), true).match(/role="tab"/g) || []).length, 4, '四张图仍用 tab');
const longShort = markup([{ ...tabDiagrams[0], short: '这是一个需要完整换行的较长短标签' }, tabDiagrams[1]], true);
assert.ok(longShort.includes('这是一个需要完整换行的较长短标签'));
const fiveMobile = markup(tabDiagrams, true);
assert.ok(fiveMobile.includes('<select') && !fiveMobile.includes('role="tablist"'), '五张图在手机上使用下拉');
assert.equal((fiveMobile.match(/<option /g) || []).length, 5);
assert.ok(fiveMobile.includes('aria-label="图解分图：模块结构"'));
const fiveDesktop = markup(tabDiagrams, false);
assert.equal((fiveDesktop.match(/role="tab"/g) || []).length, 5, '桌面保持 tab');
assert.ok(!fiveDesktop.includes('<select'));

// 验证手机触屏下相关选择器的层叠，尤其检查稍后的 pointer:coarse 规则。
const css = postcss.parse(await readFile(new URL('../src/style.css', import.meta.url), 'utf8'));
function mediaMatches(query, width, height, coarse, reduced) {
  return query.split(',').some(part => {
    if (/pointer\s*:\s*coarse/.test(part) && !coarse) return false;
    if (/prefers-reduced-motion/.test(part) && !reduced) return false;
    if (/orientation\s*:\s*landscape/.test(part) && width <= height) return false;
    for (const m of part.matchAll(/\((width|height)\s*(<|>=)\s*(\d+)px\)/g)) {
      const actual = m[1] === 'width' ? width : height, limit = Number(m[3]);
      if (m[2] === '<' ? actual >= limit : actual < limit) return false;
    }
    for (const m of part.matchAll(/\(max-(width|height)\s*:\s*(\d+)px\)/g)) {
      if ((m[1] === 'width' ? width : height) > Number(m[2])) return false;
    }
    return true;
  });
}
function computed(selectors, width = 320, height = 640, coarse = true, reduced = false) {
  const values = new Map();
  css.walkRules(rule => {
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type === 'atrule' && parent.name === 'media' && !mediaMatches(parent.params, width, height, coarse, reduced)) return;
    }
    const specificity = Math.max(-1, ...rule.selectors.map(selector => selectors[selector.trim()] ?? -1));
    if (specificity < 0) return;
    rule.walkDecls(decl => {
      const previous = values.get(decl.prop), priority = decl.important ? 1 : 0;
      if (!previous || priority > previous.priority || priority === previous.priority && specificity >= previous.specificity)
        values.set(decl.prop, { value: decl.value, specificity, priority });
    });
  });
  return Object.fromEntries([...values].map(([key, value]) => [key, value.value]));
}
const tabSelectors = { '.dl-diagram-tab': 10, '.dl-diagram-tabs .dl-diagram-tab': 20 };
const phoneTab = computed(tabSelectors);
assert.equal(phoneTab['min-width'], '0', '触屏扩大目标尺寸不能挤破等分布局');
assert.equal(phoneTab.flex, '1 1 0');
assert.equal(computed(tabSelectors, 900, 700, true)['min-width'], '40px', '平板触屏保留点按宽度');
const phoneShort = computed({ '.dl-diagram-tab-short': 10 });
assert.equal(phoneShort['white-space'], 'normal');
assert.equal(phoneShort['overflow-wrap'], 'anywhere');
assert.equal(phoneShort.overflow, 'visible');
const phoneBar = computed({ '.dl-diagram-tabs': 10 });
assert.equal(phoneBar.height, 'auto');
assert.equal(phoneBar['min-height'], '44px');
const phoneWrap = computed({ '.canvas-wrap-full': 10, '.canvas-wrap-full:has(.dl-diagram-tabs)': 20 });
assert.match(phoneWrap['--float-top'], /var\(--diagram-tabs-bottom/, '图例间距随 tab 实际高度调整');
for (const [width, height] of [[393, 852], [360, 780], [852, 393]]) {
  const tab = computed(tabSelectors, width, height);
  assert.equal(tab['min-height'], '44px', `${width}x${height} compact tab 保留 44px 点按高度`);
  if (width < 700) assert.equal(tab['min-width'], '0', '44px 高度不能挤破等分 tab');
  for (const selector of ['.dl-pop-close', '.dl-pop-crumb', '.dl-pop-read', '.dl-pop-object', '.dl-toc-collapse']) {
    const target = computed({ [selector]: 10 }, width, height);
    assert.equal(target['min-height'], '44px', `${width}x${height} ${selector} 点按高度`);
    assert.equal(target['min-width'], '44px', `${width}x${height} ${selector} 点按宽度`);
  }
  const fab = computed({ '.dl-toc-fab': 10 }, width, height);
  assert.equal(fab.width, 'max-content', `${width}x${height} FAB 随文案伸展`);
  assert.notEqual(fab['text-overflow'], 'ellipsis', 'FAB 不截断 Contents 或步数');
}
assert.equal(computed({ '.dl-toc-row.on': 20 }, 320, 640, true, true).animation, 'none', 'reduced-motion 下目录不闪');
assert.equal(computed({ '.progress>div': 11 }, 320, 640, true, true).transition, 'none', 'reduced-motion 下进度直接到位');
console.log('通过：实时新增 ID、首屏及跨会话、连续推送、手机短标签、切图控件及触屏布局层叠');
