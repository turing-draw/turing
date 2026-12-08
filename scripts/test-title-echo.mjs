// 桌面阅读列里子点标题单独显示，正文开头不能再重复标题或标题标签（2026-11-10 17:20：「右侧看见了两个为什么这样设计」）。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTitleEcho, readerPointContent } from '../src/lib/lesson.mjs';

assert.equal(stripTitleEcho('为什么这样设计：调度循环单独占一个进程', '**为什么这样设计**：GPU 每一步越快'), 'GPU 每一步越快');
assert.equal(stripTitleEcho('为什么这样设计：x', '为什么这样设计：GPU'), 'GPU');
assert.equal(stripTitleEcho('代价：多一次拷贝', '**代价**：多拷贝'), '多拷贝');
assert.equal(stripTitleEcho('两个进程', '两个进程：API 和 Core'), 'API 和 Core');
assert.equal(stripTitleEcho('两个进程', '**两个进程**\n正文'), '正文');
// 不是重复：标签后面没有分隔，只是正文刚好以同样的字开头。
assert.equal(stripTitleEcho('代价：多一次拷贝', '代价很高'), '代价很高');
assert.equal(stripTitleEcho('A', '正文'), '正文');
assert.equal(stripTitleEcho('', '正文'), '正文');
assert.deepEqual(readerPointContent({ title: '代价：x', text: '**代价**：正文\n---补充---\n更多' }), { text: '正文', more: '更多' });

// 全章扫描：每个子点经过阅读列转换后，正文开头都不重复标题或标题标签。
const label = title => title.split(/[：:]/)[0].trim();
const plain = text => text.replace(/\*\*/g, '').trimStart();
for (const path of ['./fixtures/authored-course.json', './fixtures/e2e-lesson.json']) {
  const data = JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const lesson = data.lesson ?? data;
  let points = 0;
  for (const step of lesson.steps) for (const point of step.points ?? []) {
    points++;
    const head = plain(readerPointContent(point).text);
    for (const cand of new Set([point.title.trim(), label(point.title)])) {
      if (!cand) continue;
      assert.ok(!(head.startsWith(cand) && /^[：:。.\s]|^$/.test(head.slice(cand.length))),
        `${path} ${step.id}/${point.id} 正文开头重复了「${cand}」：${head.slice(0, 30)}`);
    }
  }
  assert.ok(points > 50, `${path} 应扫到子点`);
}
console.log('title echo ok');
