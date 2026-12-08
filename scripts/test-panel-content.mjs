import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { relatedStepEdges } from '../src/lib/stepMotion.ts';
import { stepHasEdge, hopKeepsStep } from '../src/lib/nodeFilter.mjs';

const source = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
assert.doesNotMatch(css, /(?:border(?:-style)?|text-decoration(?:-style)?)\s*:[^;}]*\bdashed\b/, '目录/讲解控件不使用跨进程边的虚线语义');
// 直接执行 App 的空白处理回调，保留真实 setter 调用，避免另写一份状态机冒充测试。
const blankBody = source.match(/const clearCanvasFocus = useCallback\(\(\) => \{([\s\S]*?)\n  \}, \[clearNarration, focusCleared, linkFocus\]\);/)?.[1];
assert.ok(blankBody, '空白处理必须可定位');
for (const compact of [false, true]) {
  for (const initialTab of ['narr', 'toc']) {
    for (const pop of [{ id: null, refs: [], sel: 0 }, { id: 'edge', refs: [], sel: 0 }, { id: 'a', refs: [{ title: '点说明' }], sel: 0 }]) {
      const state = { pop, tab: initialTab, link: { ids: ['a'] }, focusCleared: false, closeCalls: 0 };
      const skipNextCamera = { current: false }, clickPan = { current: ['a'] };
      // 两种布局点空白都关卡片；清强调不改变镜头。
      const bindings = { compact, pop, skipNextCamera, clickPan, focusCleared: state.focusCleared, linkFocus: state.link,
        clearNarration() { state.closeCalls++; state.pop = null; },
        setPop(value) { state.closeCalls++; state.pop = value; },
        setLinkFocus(value) { state.link = value; }, setFocusCleared(value) { state.focusCleared = value; },
      };
      Function(...Object.keys(bindings), blankBody)(...Object.values(bindings));
      assert.equal(state.tab, initialTab);
      assert.equal(state.pop, null, '宽屏和 compact 均关闭');
      assert.equal(state.closeCalls, 1);
      assert.equal(state.focusCleared, true, '两端都清常亮强调');
      assert.equal(state.link, null);
      {
        assert.equal(state.link, null);
        assert.equal(skipNextCamera.current, true, '清链接焦点不能把镜头移回整步');
        assert.equal(clickPan.current, null);
        skipNextCamera.current = false; // renderStep 已消费第一次空白的镜头标记。
        bindings.focusCleared = state.focusCleared; bindings.linkFocus = state.link; bindings.pop = state.pop;
        Function(...Object.keys(bindings), blankBody)(...Object.values(bindings));
        assert.equal(skipNextCamera.current, false, '重复空白不留镜头标记');
        assert.equal(state.pop, null);
        assert.equal(state.closeCalls, 2, '重复空白保持关闭，不再留下镜头标记');
      }
    }
  }
}
// 方案 B（11-11）：不在任何步骤里的框只显示自身标签；连框都不是的 id 才走空白处理。
assert.match(source, /if \(!item\) \{ clearCanvasFocus\(\); return; \}/);
assert.match(source, /openFor, clearCanvasFocus\);/, '真正未命中元素也走相同空白处理');
// openFor 可带第二个参数 opts（#151 点线 hop），匹配两种签名；本用例是普通点线，opts 为空。
// 重复空白不会重跑 effect；下次点无 refs 的边也必须释放遗留的镜头抑制标记。
const edgeBody = source.match(/const openFor = useCallback\(\(id: string(?:, opts\?: \{[^}]*\})?\) => \{([\s\S]*?)\n  \}, \[lesson, jumpTo, refIndex, clearCanvasFocus, showStop, compact, remember\]\);/)?.[1];
assert.ok(edgeBody);
{
  const state = { pop: null, focusCleared: true, link: null }, skipNextCamera = { current: true };
  const bindings = { id: 'loose-edge', opts: undefined, stepHasEdge, hopKeepsStep, lesson: { edges: [{ id: 'loose-edge' }] }, refIndex: new Map(), skipNextCamera,
    clearCanvasFocus() { assert.fail('边信息应保留为讲解'); }, setFocusCleared(value) { state.focusCleared = value; },
    jumpTo() { assert.fail('本用例没有讲解引用'); }, leaveOverview() {}, remember() {}, overviewStartRef: { current: false }, animate: { current: true }, stepRef: { current: 1 }, activePointRef: { current: null },
    setLinkFocus(value) { state.link = value; }, setPop(value) { state.pop = value; }, showDesktopNarration() {}, setNodeFilter(value) { state.filter = value; },
  };
  Function(...Object.keys(bindings), edgeBody)(...Object.values(bindings));
  assert.equal(skipNextCamera.current, false);
  assert.equal(state.focusCleared, false);
  assert.equal(state.pop.id, 'loose-edge');
  assert.deepEqual(state.link.ids, ['loose-edge']);
  assert.equal(state.filter, null, '点线不进筛选');
}
assert.match(source, /focusOverride: overviewStart \|\| focusCleared \? \[\]/);
assert.doesNotMatch(source, /dimPopOpen|setDim\(|dimOthers|draw-learn-dim-others"\)\s*===/, "调暗其他部分已删除");
assert.match(source, /onClick=\{clearNarration\}>×/, '关闭按钮保持原回调');
assert.match(source, /e\.preventDefault\(\); e\.stopImmediatePropagation\(\); clearNarration\(\);/, 'Esc 关闭讲解');
assert.doesNotMatch(source, /dl-pop-intro|setIntroOpen/);
// 2026-11-10：目录只列步骤和子点，不再显示导语。
assert.doesNotMatch(source, /<TocIntro|dl-toc-intro/);
assert.doesNotMatch(source, /DemoButton|playDemo|demoPlaying/, '演示按钮已删除（2026-11-10）');

// 2026-11-10 17:35：「源码」功能整个删除，界面不再有源码开关、源码卡片或查看源码入口。
assert.doesNotMatch(source, /SourceCard|CodeNamesToggle|showCodeNames|draw-learn-show-code-names|显示源码名|查看源码|sourceIndex|dl-source-entry-hint/, '源码功能已删除');
assert.doesNotMatch(css, /\.dl-src-toggle|\.dl-source-card|\.dl-point-sources|\.dl-source-entry-hint/, '源码样式已删除');


const edges = [
  { id: 'ab', from: 'a', to: 'b' }, { id: 'ba', from: 'b', to: 'a', back: true },
  { id: 'bc', from: 'b', to: 'c' }, { id: 'xy', from: 'x', to: 'y', diagram: 'flow' },
];
const lesson = { diagrams: [{ id: 'module' }, { id: 'flow' }], nodes: ['a', 'b', 'c'].map(id => ({ id })).concat(['x', 'y'].map(id => ({ id, diagram: 'flow' }))), edges, groups: [{ id: 'g', children: ['a', 'b'] }] };
const ids = (focus, pointFocus, diagram = 'module') => relatedStepEdges(lesson, { focus }, pointFocus ? { focus: pointFocus } : null, diagram).map(e => e.id);
assert.deepEqual(ids(['a', 'b'], null), ['ab', 'ba'], '按 lesson 原顺序；回程边不反转');
assert.deepEqual(ids(['a'], ['b']), ['ab', 'ba', 'bc'], '子点单节点只取自身邻边，不合并整步');
assert.deepEqual(ids(['a', 'b', 'bc'], null), ['bc'], '显式边优先，不混入自动推断的边');
assert.deepEqual(ids(['bc'], ['ba', 'ab']), ['ba', 'ab'], '只取子点显式边，按 focus 顺序');
assert.deepEqual(ids(['xy', 'a', 'b'], null), ['ab', 'ba'], '其他图的显式边不阻止当前图推断');
assert.deepEqual(ids(['xy', 'a', 'b'], null, 'flow'), ['xy']);
assert.deepEqual(ids(['a'], null), ['ab', 'ba']);
assert.deepEqual(ids(['g'], null), [], '不自动把组展开成子节点');
assert.deepEqual(ids([], []), []);
assert.deepEqual(relatedStepEdges(lesson, undefined, null, 'module'), []);
assert.strictEqual(relatedStepEdges(lesson, { focus: ['ba'] }, null, 'module')[0], edges[1], '不改写 back/from/to');
console.log('通过：宽屏和 compact 点空白关闭并清焦点、目录不含导语、无演示按钮、相关边选择');

// 2026-11-10 20:02：图例按钮、面板、快捷键和偏好全部删除，不能留死代码或样式。
assert.doesNotMatch(source, /dl-legend|LEGEND_KEY|legendOpen|toggleLegend|SequenceGuide|buildLegendRows/, 'main.tsx 不应再有图例入口');
assert.doesNotMatch(css, /\.dl-legend|\.dl-sequence-guide/, 'style.css 不应再有图例样式');
assert.doesNotMatch(source, /['"`>]图例</, '界面文字不应出现「图例」按钮');
console.log('PASS 无图例入口');

// 2026-11-10 20:07：界面文字统一叫「图解」，不叫课程。只看字符串和 JSX 文字，注释、标识符、API 字段、localStorage 键不算。
{
  const { readdirSync } = await import('node:fs');
  const files = ['../index.html', '../server/session.mjs', '../server/index.mjs',
    ...readdirSync(new URL('../src', import.meta.url), { recursive: true }).filter(f => /\.(tsx?|mjs)$/.test(f)).map(f => `../src/${f}`)];
  const WORDS = /课程|本课|第\s*\d+\s*课|章节学习|学习进度|教材/;
  const bad = [];
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:\\'"`])\/\/.*$/gm, '$1');
    text.split('\n').forEach((line, i) => { if (WORDS.test(line)) bad.push(`${file}:${i + 1}: ${line.trim().slice(0, 80)}`); });
  }
  assert.deepEqual(bad, [], '界面文字不应出现「课程」措辞');
  console.log('PASS 界面文字没有「课程」措辞');
}
