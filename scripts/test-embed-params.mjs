// 官网嵌入用的地址参数：?embed=1、?theme=light|dark、?lang=zh|en、?step=N&point=M、?chrome=0；不认识的取值按「没带」处理，越界夹到有效范围。
import assert from 'node:assert/strict';
import { parseViewParams, resolveStart } from '../src/lib/embedParams.mjs';

const none = { embed: false, chrome: true, theme: null, lang: null, start: null };
for (const search of ['', '?', undefined, null, '?session=abc', '?embed=0', '?embed=', '?embed', '?embed=no', '?theme=blue&lang=fr', '?theme=&lang=', '?point=3'])
  assert.deepEqual(parseViewParams(search), none, String(search));
const first = { step: 1, point: 1 };
assert.deepEqual(parseViewParams('?embed=1'), { embed: true, chrome: true, theme: null, lang: null, start: first });
assert.equal(parseViewParams('?embed=true').embed, true);
assert.equal(parseViewParams('?embed=TRUE').embed, true);
assert.deepEqual(parseViewParams('?embed=1&theme=dark&lang=en'), { embed: true, chrome: true, theme: 'dark', lang: 'en', start: first });
assert.deepEqual(parseViewParams('theme=Light&lang=ZH'), { embed: false, chrome: true, theme: 'light', lang: 'zh', start: null });
assert.deepEqual(parseViewParams(new URLSearchParams({ theme: 'dark', stream: 'default' })), { embed: false, chrome: true, theme: 'dark', lang: null, start: null });
// 重复参数取第一个，和 URLSearchParams.get 一致
assert.equal(parseViewParams('?theme=dark&theme=light').theme, 'dark');

// step / point
const start = search => parseViewParams(search).start;
assert.deepEqual(start('?embed=1&point=2'), first, '嵌入模式不带 step：point 也按默认');
assert.deepEqual(start('?step=3'), { step: 3, point: 1 }, '普通模式带 step 也生效，point 缺省 1');
assert.deepEqual(start('?embed=1&step=2&point=4'), { step: 2, point: 4 });
assert.deepEqual(start('?embed=1&step=0'), { step: 0, point: 1 }, 'step=0 是整图总览');
assert.deepEqual(start('?step=-2&point=-1'), { step: 0, point: 1 }, '负数夹到 0 / 1');
assert.deepEqual(start('?step=abc&point=x'), first, '非数字按 1');
assert.deepEqual(start('?step=2.5&point=1e2'), first, '非整数按非法值');
assert.deepEqual(start('?step= 2 &point=+3'), { step: 2, point: 3 });

const steps = [
  { id: 10, points: [{ id: 'ov', role: 'overview', title: '模块图位置' }, { id: 'a' }, { id: 'b' }] },
  { id: 20 },
  { id: 30, points: [{ id: 'c' }] },
];
assert.deepEqual(resolveStart(steps, first), { stepId: 10, pointId: 'a' }, 'overview 子点不算序号');
assert.deepEqual(resolveStart(steps, { step: 1, point: 9 }), { stepId: 10, pointId: 'b' }, 'point 越界夹到最后一个');
assert.deepEqual(resolveStart(steps, { step: 2, point: 1 }), { stepId: 20, pointId: null }, '没有子点时整步打开');
assert.deepEqual(resolveStart(steps, { step: 99, point: 1 }), { stepId: 30, pointId: 'c' }, 'step 越界夹到最后一步');
assert.equal(resolveStart(steps, { step: 0, point: 1 }), null);
assert.equal(resolveStart(steps, null), null);
assert.equal(resolveStart([], first), null);
// chrome=0 只在嵌入模式隐藏控件；不带、非关闭取值、或不在嵌入模式时保持显示。
assert.equal(parseViewParams('?embed=1&chrome=0').chrome, false);
assert.equal(parseViewParams('?embed=1&chrome=false').chrome, false);
assert.equal(parseViewParams('?embed=1&chrome=OFF').chrome, false);
assert.equal(parseViewParams('?embed=1&chrome=no').chrome, false);
assert.equal(parseViewParams('?embed=1').chrome, true, '嵌入默认显示控件');
assert.equal(parseViewParams('?embed=1&chrome=1').chrome, true);
assert.equal(parseViewParams('?embed=1&chrome=').chrome, true, '空值按没带');
assert.equal(parseViewParams('?chrome=0').chrome, true, '非嵌入模式 chrome=0 不生效');
assert.deepEqual(parseViewParams('?embed=1&step=0&chrome=0'), { embed: true, chrome: false, theme: null, lang: null, start: { step: 0, point: 1 } });

console.log('PASS embed params: embed/theme/lang/step/point/chrome 解析，未知取值回落默认、越界夹到有效范围');
