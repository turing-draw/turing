// 2026-11-10 界面精简：讲解里的取景链接、站外链接判断、箭头按来源模块上色。
import assert from 'node:assert/strict';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { isExternalHref, nodeTerms, parseViewHref, remarkViewLinks, viewPlan } from '../src/lib/viewLinks.ts';
import { edgeSourceStroke, colors } from '../src/lib/lineStyle.ts';

const lesson = {
  nodes: [
    { id: 'api', label: '【模块】API 侧入口插座\n细节', color: 'blue' },
    { id: 'queue', label: 'inbox_queue', color: 'green' },
    { id: 'core', label: 'CardPress / 主台' },
    { id: 'out', label: 'outbox_queue', color: 'violet' },
  ],
  edges: [], groups: [{ id: 'g', label: '分组', children: ['api'], color: 'red' }],
};
assert.deepEqual(nodeTerms('【模块】API 侧入口插座\n细节'), ['API 侧入口插座']);
assert.deepEqual(nodeTerms('CardPress / 主台'), ['CardPress / 主台', 'CardPress', '主台']);
assert.deepEqual(nodeTerms('a'), [], '过短的词不做链接');

const frames = [{ ids: ['api', 'queue'] }, { ids: ['queue', 'core'] }, { ids: ['out'] }];
const plan = viewPlan(lesson, frames);

const links = (text, views = plan) => {
  const tree = fromMarkdown(text);
  remarkViewLinks(views)()(tree);
  const out = [];
  const walk = node => { if (node.type === 'link') out.push([node.url, node.children.map(c => c.value).join('')]); (node.children || []).forEach(walk); };
  walk(tree);
  return out;
};
assert.deepEqual(links('inbox_queue [入口](node:api)', viewPlan(lesson, frames.slice(0, 1))), [['node:api', '入口']], '只有一个取景时不改写链接');
assert.deepEqual(links('[A](node:api) [Q](node:queue) [C](node:core) [O](node:out)').map(([url]) => url),
  ['view:0', 'view:0', 'view:1', 'view:2'], '节点归第一个包含它的取景');
const anchored = viewPlan(lesson, [{ ids: ['out'], focus: ['api', 'out', 'core'] }, { ids: ['queue', 'out'] }]);
assert.deepEqual(links('[入口](node:api) CardPress', anchored), [['node:api', '入口']], '高亮但不入镜的对象保留对象定位，也不自动标词');
assert.deepEqual(links('[两个目标](node:out,queue)', anchored), [['view:1', '两个目标']], '使用同时框住全部对象的第一景');
assert.deepEqual(links('[分开的目标](node:api,out)', anchored), [['node:api,out', '分开的目标']], '没有同景覆盖时保留完整对象链接');
assert.deepEqual(links('请求先到 API 侧入口插座，再进 inbox_queue，由 CardPress 处理，结果写入 outbox_queue。'),
  [['view:0', 'API 侧入口插座'], ['view:1', 'CardPress'], ['view:2', 'outbox_queue']],
  '每个取景只标第一次出现；inbox_queue 归取景 0，已标过就不再重复');
assert.deepEqual(links('看 [输入队列](node:queue) 和 `outbox_queue` 代码'), [['view:0', '输入队列']], '已有 node 链接直接改成取景链接，代码里的词不标');
assert.deepEqual(links('MyCardPressX 不是 CardPress'), [['view:1', 'CardPress']], '英文词要整词匹配');
assert.deepEqual(links('[外链](https://example.com) 提到 outbox_queue'), [['https://example.com', '外链'], ['view:2', 'outbox_queue']], '不进入已有链接');
assert.equal(parseViewHref('view:3'), 3);
assert.equal(parseViewHref('node:a'), null);

assert.equal(isExternalHref('https://github.com/example/workshop', 'https://demo.turing.cztcode.com'), true);
assert.equal(isExternalHref('https://demo.turing.cztcode.com/x', 'https://demo.turing.cztcode.com'), false, '同站链接不算外链');
assert.equal(isExternalHref('node:a', 'https://demo.turing.cztcode.com'), false);
assert.equal(isExternalHref('/relative', 'https://demo.turing.cztcode.com'), false);

assert.equal(edgeSourceStroke(lesson, { from: 'queue', color: 'red' }), colors.green[0], '箭头用来源节点的颜色');
assert.equal(edgeSourceStroke(lesson, { from: 'core' }), colors.blue[0], '未设色节点按默认蓝色绘制');
assert.equal(edgeSourceStroke(lesson, { from: 'g' }), colors.red[0], '来源是有色分组时用分组色');
assert.equal(edgeSourceStroke(lesson, { from: 'missing', color: 'violet' }), colors.violet[0], '没有来源时保留原色');
console.log('test-view-links: ok');
