import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { explanationHtml, htmlFields, localizedHtml, htmlMessage, htmlSrcDoc, HTML_EXPLANATION_LIMIT as limit } from '../src/lib/htmlExplanation.mjs';
import { validateLesson, checkPoints } from '../src/lib/lesson.mjs';

const fixture = JSON.parse(await readFile('scripts/fixtures/html-explanation.json', 'utf8'));
const step = fixture.lesson.steps[0];
const warnings = [], warn = console.warn;
console.warn = value => warnings.push(value);
try {
  assert.equal(explanationHtml('x'.repeat(limit)), 'x'.repeat(limit));
  assert.equal(explanationHtml('x'.repeat(limit + 1)), undefined);
  assert.equal(explanationHtml('中'.repeat(Math.ceil(limit / 3))), undefined);
  assert.equal(warnings.length, 2);
} finally { console.warn = warn; }
for (const value of [null, undefined, 42, {}, '', '  ']) assert.equal(explanationHtml(value), undefined);
assert.equal(localizedHtml(step, 'en'), step.html_en);
assert.equal(localizedHtml({ html: 'zh' }, 'en'), 'zh');
assert.equal(localizedHtml({ html: 'zh', html_en: 'x'.repeat(limit + 1) }, 'en').length, limit + 1);
assert.deepEqual(htmlFields({ html: false, html_en: 'English' }), { html_en: 'English' });
assert.equal(validateLesson(fixture.lesson).steps[0].html, step.html);
assert.equal(validateLesson(fixture.lesson).steps[0].html_en, step.html_en);
assert.equal(checkPoints(step.points)[0].html, step.points[0].html);
const frame = {}, other = {};
const msg = (data, source = frame) => htmlMessage({ source, data: { channel: 'turing-html', ...data } }, frame);
assert.equal(msg({ type: 'node', id: 'output' }, other), null);
assert.equal(msg({ type: 'key', key: 'F5' }), null);
assert.equal(msg({ type: 'height', height: Infinity }), null);
assert.equal(msg({ type: 'height', height: -1 }), null);
assert.equal(msg({ type: 'navigate', url: 'https://example.com' }), null);
assert.equal(msg({ type: 'term', id: {} }), null);
assert.equal(msg({ type: 'node', id: 'output', channel: 'other' }), null);
assert.equal(htmlMessage({ source: frame, data: null }, frame), null);
assert.deepEqual(msg({ type: 'node', id: 'output' }), { type: 'node', id: 'output' });
const doc = htmlSrcDoc(step.html, { theme: 'dark', locale: 'en', reducedMotion: true });
assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('<script>'));
assert.ok(doc.indexOf('<base href="about:blank">') < doc.indexOf('Content-Security-Policy'), 'blank base precedes CSP');
assert.match(doc, /default-src 'none'/);
assert.match(doc, /img-src data: blob:/);
assert.doesNotMatch(doc, /allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
assert.match(doc, /frame-src 'none'/, 'shell CSP refuses navigations of the authored frame');
assert.ok(!doc.includes('<script>document.querySelector'), 'authored markup is JSON-escaped inside the shell');
assert.deepEqual(msg({ type: 'navigated' }), { type: 'navigated' });
assert.deepEqual(msg({ type: 'pointer' }), { type: 'pointer' });
assert.ok(doc.includes('x-dns-prefetch-control') && doc.includes('RTC'), 'inner bootstrap disables DNS prefetch and WebRTC');
{
  const { validateCourseSession } = await import('../src/lib/course-cache-schema.mjs');
  const course = validateCourseSession({ sessionId: fixture.sessionId, title: fixture.lesson.title, lesson: fixture.lesson });
  assert.equal(course.lesson.steps[0].html, step.html);
  assert.equal(course.lesson.steps[0].points[0].html, step.points[0].html);
}

const dir = await mkdtemp(join(tmpdir(), 'turing-html-'));
process.env.RUN_DIR = dir;
process.env.TURING_CLOUD_SYNC = '0';
try {
  const { createSession, pushStep, getCurrentSession } = await import('../server/session.mjs');
  await createSession('HTML fixture', { test: true });
  await pushStep({ narration: { title: step.title, text: step.narration, html: step.html, html_en: step.html_en }, points: step.points,
    ops: [...fixture.lesson.nodes.map(node => ({ op: 'add', node })), ...fixture.lesson.edges.map(edge => ({ op: 'add', edge }))], glossary: fixture.lesson.glossary });
  const saved = await getCurrentSession();
  assert.equal(saved.test, true);
  assert.equal(saved.lesson.steps[0].html, step.html);
  assert.equal(saved.lesson.steps[0].html_en, step.html_en);
  assert.equal(saved.lesson.steps[0].points[0].html, step.points[0].html);
  await pushStep({ narration: { title: 'override', text: 'fallback', html: 'old' }, html: 'new', html_en: 'English' });
  assert.equal((await getCurrentSession()).lesson.steps[1].html, 'new');
} finally { await rm(dir, { recursive: true, force: true }); }
console.log('PASS HTML protocol, UTF-8 limit, message whitelist/source, push/read roundtrip');
