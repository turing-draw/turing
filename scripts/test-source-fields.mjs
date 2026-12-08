import assert from 'node:assert/strict';
import { applyOps, validateLesson } from '../src/lib/lesson.mjs';
import { DEFAULT_SOURCE_REPO, checkSourceRepo, githubSourceUrl, ideSourceUrl, isAllowedSourceUrl, normalizeSourceRoot, parseSourceLocation } from '../src/lib/sourceLinks.mjs';

const old = { title: '旧课', nodes: [{ id: 'a', label: '处理请求', shape: 'rectangle', step: 1 }, { id: 'b', label: '调度', shape: 'rectangle', step: 1 }], edges: [{ id: 'e', from: 'a', to: 'b', step: 1 }], steps: [] };
const original = structuredClone(old);
assert.equal(validateLesson(old).nodes[0].label, '处理请求');
assert.deepEqual(old, original, '校验旧课程不能修改输入');

const src = 'workshop/引擎 空格#?%&.py:1711';
const code = ['WorkshopDesk', 'step()'];
const repo = { owner: 'example-org', repo: 'repo_name', commit: 'a1b2c3d' };
const ops = [
  { op: 'set', lesson: { sourceRepo: repo } },
  { op: 'update', id: 'a', patch: { code, src } },
  { op: 'update', id: 'e', patch: { code: 'enqueue', src: 'workshop/queue.py:2' } },
];
const lesson = applyOps(old, ops);
assert.deepEqual(lesson.sourceRepo, repo);
assert.deepEqual(lesson.nodes[0].code, code);
assert.equal(lesson.nodes[0].src, src);
assert.deepEqual(lesson.nodes[0].refs, code.map(name => ({ code: name, src })));
assert.equal(lesson.edges[0].code, 'enqueue');
assert.deepEqual(lesson.edges[0].refs, [{ code: 'enqueue', src: 'workshop/queue.py:2' }]);
assert.deepEqual(applyOps(lesson, [{ op: 'update', id: 'e', patch: { code: 'new_name' } }]).edges[0].refs, [{ code: 'new_name', src: 'workshop/queue.py:2' }]);
assert.deepEqual(applyOps(old, [{ op: 'update', id: 'a', patch: { src: 'a.py:1' } }]).nodes[0].refs, [{ code: '', src: 'a.py:1' }]);
const refs = [{ code: 'send', src: 'examples/workshop/sender.ts:12', side: '发送' }, { code: 'receive', src: 'examples/workshop/desk.ts:34', side: '接收' }];
assert.deepEqual(applyOps(old, [{ op: 'update', id: 'e', patch: { refs } }]).edges[0].refs, refs);
for (const value of [null, {}, 'bad', Array(7).fill({ code: 'x' }), [{}], [{ code: 5 }], [{ code: 'x'.repeat(81) }], [{ code: 'x', src: '../bad:1' }], [{ code: 'x', side: '其他' }], [{ code: 'x', url: 'javascript:alert(1)' }]]) {
  for (const id of ['a', 'e']) assert.throws(() => applyOps(old, [{ op: 'update', id, patch: { refs: value } }]), /refs/);
}
assert.equal(applyOps(lesson, [{ op: 'set', lesson: { sourceRepo: null } }]).sourceRepo, undefined);
assert.deepEqual(old, original, '增量操作不能修改原课程');

for (const value of [null, 5, {}, [], ['ok', 2], Array(7).fill('x'), '', '   ', 'x'.repeat(81), ['x', 'a\nb']]) {
  for (const id of ['a', 'e']) assert.throws(() => applyOps(old, [{ op: 'update', id, patch: { code: value } }]), /code/, `${id} code=${JSON.stringify(value)}`);
}
for (const value of [null, 3, '', 'a.py', '/abs/a.py:3', '../secret:2', 'a/../secret:2', 'a//b:3', 'a\\b:1', 'a.py:0', 'a.py:-1', 'a.py:01', 'a.py:1.5', 'a.py:9007199254740992', 'http://evil/a:2', 'a\nb:1', 'a'.repeat(200) + ':1']) {
  for (const id of ['a', 'e']) assert.throws(() => applyOps(old, [{ op: 'update', id, patch: { src: value } }]), /src/, `${id} src=${JSON.stringify(value)}`);
}
for (const value of [null, 'https://github.com/x/y', {}, { ...repo, owner: 'x/y' }, { ...repo, owner: '-bad' }, { ...repo, owner: 'bad-' }, { ...repo, owner: 'bad--name' }, { ...repo, owner: 'a'.repeat(40) }, { ...repo, repo: '../bad' }, { ...repo, commit: 'main' }, { ...repo, commit: 'a'.repeat(41) }, { ...repo, url: 'https://evil.test' }]) {
  assert.throws(() => validateLesson({ ...old, sourceRepo: value }), /sourceRepo/);
  if (value !== null) assert.throws(() => applyOps(old, [{ op: 'set', lesson: { sourceRepo: value } }]), /sourceRepo/);
}
// 同一批操作中的非法值不能靠后续更新或删除掩盖。
for (const [field, invalid, valid] of [
  ['code', ['ok', 3], 'valid'],
  ['src', '../outside.py:1', 'workshop/core.py:1'],
  ['refs', [{ code: 'send', side: '其他' }], [{ code: 'send', side: '发送' }]],
]) {
  for (const id of ['a', 'e']) {
    assert.throws(() => applyOps(old, [
      { op: 'update', id, patch: { [field]: invalid } },
      { op: 'update', id, patch: { [field]: valid } },
    ]), new RegExp(field), `${id} 的非法 ${field} 不能被后续更新掩盖`);
    const item = id === 'a' ? { id: 'new-node', label: '新节点' } : { id: 'new-edge', from: 'a', to: 'b' };
    for (const tail of [
      { op: 'update', id: item.id, patch: { [field]: valid } },
      { op: 'remove', id: item.id },
    ]) {
      const add = id === 'a' ? { op: 'add', node: { ...item, [field]: invalid } } : { op: 'add', edge: { ...item, [field]: invalid } };
      assert.throws(() => applyOps(old, [add, tail]), new RegExp(field), `${item.id} 的非法 ${field} 不能被后续操作掩盖`);
    }
  }
}
assert.throws(() => applyOps(old, [
  { op: 'set', lesson: { sourceRepo: { ...repo, commit: 'main' } } },
  { op: 'set', lesson: { sourceRepo: repo } },
]), /sourceRepo/, '非法仓库配置不能被后续设置掩盖');
assert.equal(DEFAULT_SOURCE_REPO, null);
assert.throws(() => checkSourceRepo(DEFAULT_SOURCE_REPO), /sourceRepo/);
for (const owner of ['a', 'a-b', 'a'.repeat(39)]) assert.equal(checkSourceRepo({ ...repo, owner }).owner, owner);
assert.deepEqual(parseSourceLocation(src), { path: 'workshop/引擎 空格#?%&.py', line: 1711 });
assert.equal(githubSourceUrl('examples/workshop/desk.ts:12'), null, '未指定仓库时不生成错误链接');
assert.equal(githubSourceUrl('workshop/card.py:12', repo), 'https://github.com/example-org/repo_name/blob/a1b2c3d/workshop/card.py#L12');
assert.equal(githubSourceUrl(src, repo), 'https://github.com/example-org/repo_name/blob/a1b2c3d/workshop/%E5%BC%95%E6%93%8E%20%E7%A9%BA%E6%A0%BC%23%3F%25%26.py#L1711');
assert.equal(githubSourceUrl('../secret:1'), null);
assert.equal(githubSourceUrl('ok.py:1', { ...repo, owner: 'evil/../../x' }), null);
assert.equal(normalizeSourceRoot('/Users/you/a b/'), '/Users/you/a b');
assert.equal(normalizeSourceRoot('C:\\Work Dir\\workshop'), 'C:/Work Dir/workshop');
assert.equal(normalizeSourceRoot('C:\\'), 'C:/', 'Windows 盘符根目录须保留斜杠');
assert.equal(normalizeSourceRoot(normalizeSourceRoot('C:\\')), 'C:/', '保存后再次读取的目录仍须有效');
assert.equal(ideSourceUrl('workshop/file.py:7', 'C:/', 'vscode'), 'vscode://file/C:/workshop/file.py:7');
assert.equal(ideSourceUrl('workshop/file.py:7', 'C:/', 'cursor'), 'cursor://file/C:/workshop/file.py:7');
assert.equal(ideSourceUrl('workshop/file.py:7', 'C:/', 'idea'), 'idea://open?file=C%3A%2Fworkshop%2Ffile.py&line=7');
for (const root of ['relative', '../repo', '/safe/../else', 'https://evil.test', '//server/share', '/bad\nroot']) assert.equal(normalizeSourceRoot(root), null);
const posixPath = '%2FUsers%2Fyou%2Fa%20b%2Fworkshop%2F%E5%BC%95%E6%93%8E%20%E7%A9%BA%E6%A0%BC%23%3F%25%26.py';
const vscodePath = '/Users/you/a%20b/workshop/%E5%BC%95%E6%93%8E%20%E7%A9%BA%E6%A0%BC%23%3F%25%26.py';
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'vscode'), `vscode://file/${vscodePath}:1711`);
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'cursor'), `cursor://file/${vscodePath}:1711`);
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'idea'), `idea://open?file=${posixPath}&line=1711`);
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'jetbrains-pycharm'), 'jetbrains://pycharm/navigate/reference?project=a%20b&path=workshop%2F%E5%BC%95%E6%93%8E%20%E7%A9%BA%E6%A0%BC%23%3F%25%26.py:1711');
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'jetbrains-idea'), 'jetbrains://idea/navigate/reference?project=a%20b&path=workshop%2F%E5%BC%95%E6%93%8E%20%E7%A9%BA%E6%A0%BC%23%3F%25%26.py:1711');
assert.equal(ideSourceUrl('workshop/a.py:4', 'C:\\Work Dir\\workshop', 'vscode'), 'vscode://file/C:/Work%20Dir/workshop/workshop/a.py:4');
assert.equal(ideSourceUrl(src, '/Users/you/a b', 'javascript'), null);
assert.equal(ideSourceUrl('../secret:1', '/safe', 'vscode'), null);
for (const url of ['javascript:alert(1)', 'data:text/html,abc', 'file:///tmp/x', 'http://github.com/x', 'https://github.com.evil.test/x', 'https://github.com@evil.test/x', 'vscode://evil/x', 'idea://evil/x']) assert.equal(isAllowedSourceUrl(url), false, url);
for (const url of ['https://github.com/x/y', 'vscode://file/a:1', 'cursor://file/a:1', 'idea://open?file=%2Fa&line=1', 'jetbrains://pycharm/navigate/reference?project=x&path=a:1']) assert.equal(isAllowedSourceUrl(url), true, url);
console.log('PASS source fields: 旧课程、增量校验、仓库覆盖、路径转义和协议限制');
