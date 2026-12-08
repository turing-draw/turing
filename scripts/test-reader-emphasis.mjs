import assert from 'node:assert/strict';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { readerEmphasis, remarkReaderMetadata } from '../src/lib/readerEmphasis.ts';
import { edgeSourceStroke } from '../src/lib/lineStyle.ts';
import { validateLesson } from '../src/lib/lesson.mjs';

const lesson = validateLesson({ title: 'Synthetic color matching', diagrams: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
  nodes: [{ id: 'sender', label: 'Sender', color: 'violet', diagram: 'a' }, { id: 'receiver', label: 'Receiver', color: 'green', diagram: 'a' },
    { id: 'foreign', label: 'Foreign', color: 'red', diagram: 'b' }],
  edges: [{ id: 'out', from: 'sender', to: 'receiver', color: 'red', diagram: 'a' },
    { id: 'back', from: 'receiver', to: 'sender', color: 'blue', back: true, diagram: 'a' },
    { id: 'other', from: 'foreign', to: 'foreign', diagram: 'b' }], steps: [] });
const before = JSON.stringify(lesson);
const block = (label, ids) => ({ children: [{ value: label + '：' }, ...ids.map(id => ({ properties: { href: `node:${id}` }, children: [{ value: id }] }))] });
for (const [label, kind, id] of [['去程', 'outbound', 'out'], ['回程', 'return', 'back']]) {
  assert.deepEqual(readerEmphasis(block(label, [id]), lesson, 'a'), { kind, colors: [edgeSourceStroke(lesson, lesson.edges.find(e => e.id === id))] }, 'use the displayed source color, not the semantic edge color');
}
assert.deepEqual(readerEmphasis(block('回程', ['sender']), lesson, 'a').colors, ['#7048e8', '#2f9e44'], 'node links preserve all incident colors');
assert.deepEqual(readerEmphasis(block('去程', ['other']), lesson, 'a').colors, [], 'foreign diagram has no swatch');
assert.deepEqual(readerEmphasis(block('去程', ['missing']), lesson, 'a').colors, [], 'unknown link cannot invent a color');
assert.equal(readerEmphasis(block('去程通道交接请求', ['out']), lesson, 'a'), null, 'only explicit labels qualify');
assert.equal(readerEmphasis(block('注意', []), lesson, 'a').kind, 'hint');
assert.equal(readerEmphasis(block('易混点', []), lesson, 'a').kind, 'hint');
// A view link retains the original graph reference, even after href is replaced.
const view = block('去程', []);
view.children.push({ properties: { href: 'view:0', 'data-reader-node': 'node:out' }, children: [{ value: '发送' }] });
assert.deepEqual(readerEmphasis(view, lesson, 'a').colors, ['#7048e8']);
for (const md of ['- **去程**：[发送](node:out)。\n- **回程**：[接收](node:back)。', '- **去程**：[发送](node:out)。\n\n- **回程**：[接收](node:back)。']) {
  const tree = fromMarkdown(md);
  const original = JSON.stringify(tree);
  remarkReaderMetadata()(tree);
  for (const item of tree.children[0].children) {
    const paragraph = item.children[0];
    assert.equal(paragraph.data.hProperties['data-reader-list'], true, 'tight and loose lists decorate their item once');
    const link = paragraph.children.find(child => child.type === 'link');
    assert.equal(link.data.hProperties['data-reader-node'], link.url);
  }
  // Strip only rendering metadata; original prose, order and targets are byte-for-byte intact.
  const withoutMetadata = JSON.stringify(tree, (key, value) => key === 'data' ? undefined : value);
  assert.equal(withoutMetadata, original);
}
assert.equal(JSON.stringify(lesson), before, 'presentation never mutates the lesson');
console.log('PASS reader emphasis: exact colors, multi-color/foreign links, view links, tight/loose lists, unchanged Markdown and lesson');
