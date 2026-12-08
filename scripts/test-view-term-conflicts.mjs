import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { remarkViewLinks, viewPlan } from '../src/lib/viewLinks.ts';

const lesson = { nodes: [{ id:'a', label:'收件箱' }, { id:'c', label:'产物仓' }], edges:[] };
const title = { id:'start', label:'产物仓', ids:['a'] };
const object = { id:'end', label:'交付检查', ids:['c'] };
function links(text, frames = [title, object]) {
  const md = fromMarkdown(text);
  remarkViewLinks(viewPlan(lesson, frames))()(md);
  return md.children[0].children.filter(node => node.type === 'link').map(node => node.url);
}

for (const frames of [[title,object],[object,title]]) test('conflicting bare term / ' + frames[0].id, () => {
  assert.deepEqual(links('写入产物仓。回看产物仓这一景。', frames), [], 'ambiguous bare term stays text');
});
test('explicit IDs and unambiguous names keep their destinations', () => {
  assert.deepEqual(links('[产物仓](node:c)'), ['view:1']);
  assert.deepEqual(links('[两端](node:a,c)'), ['node:a,c']);
  assert.deepEqual(links('回看交付检查。'), ['view:1']);
  assert.deepEqual(links('打开收件箱。'), ['view:0']);
  assert.deepEqual(links('写入产物仓。', [{...title, ids:['c']}, {...object, ids:['a']}]), ['view:0']);
});

test('a shorter link must not claim part of a conflicting name', () => {
  const frames = [title, object, {id:'part', label:'产物', ids:[]}];
  assert.deepEqual(links('写入产物仓。检查产物。', frames), ['view:2']);
  const md = fromMarkdown('写入产物仓。检查产物。');
  remarkViewLinks(viewPlan(lesson, frames))()(md);
  assert.equal(md.children[0].children[0].value, '写入产物仓。检查');
});
test('a title cannot silently stand in for a same-named object outside the frames', () => {
  assert.deepEqual(links('写入产物仓。', [title, {...object, ids:[]}]), []);
  assert.deepEqual(links('[产物仓](node:c)', [title, {...object, ids:[]}]), ['node:c']);
});
