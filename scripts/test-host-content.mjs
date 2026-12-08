// 按 Host 决定页面显示哪份图解：demo 显示打包的自讲解，vllm 与本地/未知域名走 default 流。
// /api/streams/* 不按 Host 分流，发布端继续向 demo 域名推 default 流。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageContentForHost, DEMO_HOST, VLLM_HOST } from '../src/lib/hostContent.mjs';
import { validateCourseSession } from '../src/lib/course-cache-schema.mjs';
import { checkDiagrams, checkNodeLinks, checkTermLinks } from '../src/lib/lesson.mjs';
import { createStreamPreviewHandler } from '../worker/stream-preview-handler.mjs';

assert.deepEqual(pageContentForHost(DEMO_HOST), { kind: 'static', sessionId: 'turing-self' });
assert.deepEqual(pageContentForHost('DEMO.Turing.CZTCODE.com'), { kind: 'static', sessionId: 'turing-self' });
assert.deepEqual(pageContentForHost('demo.turing.cztcode.com:443'), { kind: 'static', sessionId: 'turing-self' });
for (const host of [VLLM_HOST, 'localhost', '127.0.0.1', '[::1]', 'turing.cztcode.com',
  'preview.turing.cztcode.com', 'turing-stream-production.example.workers.dev', '', undefined]) {
  assert.deepEqual(pageContentForHost(host), { kind: 'stream', streamId: 'default' }, String(host));
}

const session = JSON.parse(readFileSync(new URL('../src/static/turing-self.json', import.meta.url), 'utf8'));
const repoSession = JSON.parse(readFileSync(new URL('../content/sessions/turing-self.json', import.meta.url), 'utf8'));
validateCourseSession(session);
assert.equal(session.sessionId, 'turing-self');
assert.deepEqual(session.lesson, repoSession.lesson, '打包自讲解与仓库正文 content/sessions/turing-self.json 保持一致');
assert.match(session.lesson.title, /拆解图灵/);
assert.ok(session.lesson.steps.length >= 8 && session.lesson.steps.length <= 12);

const sessionEn = JSON.parse(readFileSync(new URL('../src/static/turing-self.en.json', import.meta.url), 'utf8'));
const validatedEn = validateCourseSession(sessionEn);
checkDiagrams(validatedEn.lesson);
checkNodeLinks(validatedEn.lesson);
checkTermLinks(validatedEn.lesson);
assert.equal(sessionEn.sessionId, 'turing-self');
assert.ok(!/\p{Script=Han}/u.test(JSON.stringify(sessionEn)), '英文自讲解不含未翻译中文字符');
assert.deepEqual(
  sessionEn.lesson.nodes.map(n => n.id),
  session.lesson.nodes.map(n => n.id),
  '英文与中文自讲解节点 ID 一一对应',
);
assert.deepEqual(
  sessionEn.lesson.edges.map(e => e.id),
  session.lesson.edges.map(e => e.id),
  '英文与中文自讲解连线 ID 一一对应',
);
assert.deepEqual(
  sessionEn.lesson.groups.map(g => g.id),
  session.lesson.groups.map(g => g.id),
  '英文与中文自讲解分组 ID 一一对应',
);
assert.deepEqual(
  sessionEn.lesson.steps.map(s => ({ id: s.id, points: (s.points ?? []).map(p => p.id) })),
  session.lesson.steps.map(s => ({ id: s.id, points: (s.points ?? []).map(p => p.id) })),
  '英文与中文自讲解步骤与子点 ID 一一对应',
);

let relayed = [];
const env = {
  STREAM_OWNER_ID: 'turing-production',
  STREAM_IDS_JSON: '["default","dealer-router"]',
  ASSETS: { fetch: async () => new Response('<html></html>') },
};
const handler = createStreamPreviewHandler({
  routeStream: async request => {
    relayed.push(new URL(request.url).href);
    return Response.json({ ok: true, schemaVersion: 1, ownerId: 'turing-production', streamId: 'default', permissions: { read: true, publish: false } });
  },
});
for (const host of [DEMO_HOST, VLLM_HOST, '127.0.0.1']) {
  const url = `https://${host}/api/streams/default/events`;
  const response = await handler(new Request(url), env);
  assert.equal(response.status, 200, host);
  const context = await handler(new Request(`https://${host}/api/streams/default/context`), env);
  assert.equal(context.status, 200);
  assert.equal((await context.json()).streamId, 'default', host);
}
assert.equal(relayed.length, 6);
assert.ok(relayed.every(href => href.includes('/api/streams/default/')), 'API 路径不按 Host 改 stream');

console.log('PASS host-content: demo→static turing-self, vllm/local/unknown→stream default, API ignores Host');
