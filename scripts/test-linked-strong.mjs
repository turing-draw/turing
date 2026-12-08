import assert from 'node:assert/strict';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { remarkLinkedStrong } from '../src/lib/remarkLinkedStrong.mjs';
const render = text => {
  const tree = fromMarkdown(text);
  remarkLinkedStrong()(tree, text);
  return tree;
};
const nodes = (tree, type) => [ ...(tree.type === type ? [tree] : []), ...(tree.children || []).flatMap(child => nodes(child, type)) ];
for (const text of [
  '再开一个**[断连监听任务](node:disc)**，等待结束。',
  '通过**[本机 ZMQ 通道](node:input,output)**交接。',
  '看**[术语](term:queue)**与**[源码](https://github.com/a/b)**。',
  '**[正常](node:input)** 与 **普通加粗**。',
  '看**[嵌套 `code`](node:input)**。',
  '看**[引用][id]**。\n\n[id]: https://example.com',
]) {
  const tree = render(text);
  assert.ok(nodes(tree, 'strong').length > 0, `应正确加粗：${text}`);
  assert.ok(nodes(tree, 'text').every(node => !node.value.includes('**')), `不能露出分隔星号：${text}`);
  const before = fromMarkdown(text);
  assert.deepEqual(nodes(tree, 'link').map(node => node.url), nodes(before, 'link').map(node => node.url), '链接目标和顺序不能变化');
}
for (const text of [
  '\\*\\*[字面](node:disc)\\*\\*',
  '`**[代码](node:disc)**`',
  '```md\n**[代码](node:disc)**\n```',
  '单个**[链接](node:disc)的未配对星号',
  '[链接](node:disc)后面**单个标记',
]) assert.deepEqual(render(text), fromMarkdown(text), `字面、转义和代码保持不变：${text}`);
console.log('PASS linked-strong: 中文邻接链接、术语、外链、引用、嵌套代码及转义星号');
