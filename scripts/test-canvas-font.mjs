import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import {
  CANVAS_FONT_FAMILY,
  CANVAS_FONT_KEY,
  DEFAULT_CANVAS_FONT,
  canvasFontFamily,
  canvasFontSpecs,
  normalizeCanvasFont,
  readCanvasFont,
  writeCanvasFont,
} from '../src/lib/canvasFont.mjs';

// 1. Preference normalization and storage resilience.
assert.equal(DEFAULT_CANVAS_FONT, 'hand');
assert.equal(normalizeCanvasFont(undefined), 'hand');
assert.equal(normalizeCanvasFont(null), 'hand');
assert.equal(normalizeCanvasFont(''), 'hand');
assert.equal(normalizeCanvasFont('hand'), 'hand');
assert.equal(normalizeCanvasFont('normal'), 'normal');
assert.equal(normalizeCanvasFont('serif'), 'hand');

assert.equal(canvasFontFamily(), 5);
assert.equal(canvasFontFamily('hand'), 5);
assert.equal(canvasFontFamily('normal'), 6);
assert.deepEqual(canvasFontSpecs('hand').map(s => s.family), ['Excalifont', 'Xiaolai']);
assert.deepEqual(canvasFontSpecs('normal').map(s => s.family), ['Nunito']);

const map = new Map();
const storage = {
  getItem: key => (map.has(key) ? map.get(key) : null),
  setItem: (key, value) => { map.set(key, String(value)); },
};
assert.equal(readCanvasFont(() => storage), 'hand', 'empty storage defaults to hand-drawn');
writeCanvasFont('normal', () => storage);
assert.equal(map.get(CANVAS_FONT_KEY), 'normal');
assert.equal(readCanvasFont(() => storage), 'normal');
writeCanvasFont('hand', () => storage);
assert.equal(map.get(CANVAS_FONT_KEY), 'hand');
assert.equal(readCanvasFont(() => storage), 'hand');
map.set(CANVAS_FONT_KEY, 'unknown');
assert.equal(readCanvasFont(() => storage), 'hand', 'unknown stored value falls back to hand-drawn');

const throwingStorage = () => { throw new Error('blocked'); };
assert.equal(readCanvasFont(throwingStorage), 'hand', 'blocked storage falls back safely');
assert.doesNotThrow(() => writeCanvasFont('normal', throwingStorage));

// 2. Real toSkeleton / diagramElements / sceneFontsReady integration.
const temp = await mkdtemp(`${tmpdir()}/turing-canvas-font-`);
const root = fileURLToPath(new URL('../', import.meta.url));
const entryId = '\0canvas-font-test-entry';
const bundle = await rolldown({
  input: entryId,
  platform: 'browser',
  onwarn(warning, warn) {
    if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning);
  },
  plugins: [{
    name: 'canvas-font-entry',
    resolveId(source) {
      if (source === entryId) return entryId;
      if (source.endsWith('?url') || source.endsWith('?worker')) return '\0url-stub';
    },
    load(id) {
      if (id === entryId) {
        return `export * from ${JSON.stringify(`${root}src/lib/toSkeleton.ts`)};\nexport * from ${JSON.stringify(`${root}src/lib/sceneFonts.ts`)};`;
      }
      if (id === '\0url-stub') return "export default ''";
      if (id.endsWith('.css')) return '';
    },
  }],
});

try {
  await bundle.write({ file: `${temp}/bundle.mjs`, format: 'esm', codeSplitting: false });
  globalThis.devicePixelRatio = 1;
  globalThis.Element = class {};
  globalThis.FontFace = class {
    status = 'loaded';
    load() { return Promise.resolve(this); }
  };
  const loads = [];
  let loadBehavior = async (descriptor, sample) => {
    loads.push({ descriptor, sample });
    return [];
  };
  let nunitoLoadedWidth = false;
  const fakeFaces = [{ family: '"Excalifont"' }, { family: '"Xiaolai"' }, { family: '"Nunito"' }];
  const fakeFonts = {
    [Symbol.iterator]: () => fakeFaces[Symbol.iterator](),
    load(descriptor, sample) {
      return loadBehavior(descriptor, sample);
    },
  };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { protocol: 'http:', origin: 'http://localhost', host: 'localhost', hostname: 'localhost', href: 'http://localhost/' },
    devicePixelRatio: 1,
    addEventListener() {},
  });
  const context = {
    font: '',
    canvas: {},
    measureText(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const size = m ? Number(m[1]) : 16;
      const isNormal = this.font.includes('Nunito');
      let width = 0;
      for (const ch of Array.from(String(text))) {
        if (ch.charCodeAt(0) > 255) width += size;
        else if (isNormal && ch === 'W') width += size * (nunitoLoadedWidth ? 1.1 : 0.75);
        else width += size * (isNormal && nunitoLoadedWidth ? 0.65 : 0.55);
      }
      return { width, actualBoundingBoxAscent: size * 0.8, actualBoundingBoxDescent: size * 0.2 };
    },
  };
  globalThis.document = {
    fonts: fakeFonts,
    documentElement: { style: {} },
    createElement: () => ({
      style: {},
      getContext: () => context,
      setAttribute() {},
      appendChild() {},
      remove() {},
    }),
    addEventListener() {},
    querySelector: () => null,
  };
  globalThis.Image = class {};

  const lib = await import(pathToFileURL(`${temp}/bundle.mjs`).href);
  const lesson = {
    title: 'Font Style Test',
    layout: 'flow',
    direction: 'LR',
    __showCodeNames: true,
    groups: [
      { id: 'workers', label: 'Worker Pool', step: 1, children: ['a', 'b'], parallel: { kind: 'pool', n: 4 } },
    ],
    nodes: [
      { id: 'a', label: '请求入口', shape: 'rectangle', color: 'blue', step: 1, refs: [{ code: 'handleRequest' }] },
      { id: 'b', label: '异步等待', shape: 'rectangle', color: 'green', step: 1, parallel: { kind: 'loop' } },
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', label: '分发任务', step: 1, refs: [{ code: 'dispatch' }] },
    ],
    steps: [{ id: 1, title: 'Step 1', narration: 'Body', focus: ['a', 'b'] }],
  };

  nunitoLoadedWidth = true;
  const handEls = lib.toSkeleton(lesson, undefined, 'hand');
  const normalEls = lib.toSkeleton(lesson, undefined, 'normal');
  const defaultEls = lib.toSkeleton(lesson);

  const nonCodeText = els => els.filter(el => el.type === 'text' && !el.customData?.dlCodeName);
  const codeText = els => els.filter(el => el.type === 'text' && el.customData?.dlCodeName);

  assert.ok(nonCodeText(handEls).length >= 6, 'includes group title, node labels, edge label, and parallel badges');
  assert.ok(codeText(handEls).length >= 2, 'includes code labels');
  assert.ok(nonCodeText(defaultEls).every(el => el.fontFamily === CANVAS_FONT_FAMILY.hand), 'default skeleton uses Excalifont');
  assert.ok(nonCodeText(handEls).every(el => el.fontFamily === CANVAS_FONT_FAMILY.hand), 'hand skeleton uses Excalifont');
  assert.ok(nonCodeText(normalEls).every(el => el.fontFamily === CANVAS_FONT_FAMILY.normal), 'normal skeleton uses Nunito');
  assert.ok(codeText(handEls).every(el => el.fontFamily === 2), 'code labels stay sans-serif in hand mode');
  assert.ok(codeText(normalEls).every(el => el.fontFamily === 2), 'code labels stay sans-serif in normal mode');

  // 3. Wide group title in normal font fits inside its group box; multiline sequence label clears arrow.
  const wideGroupLesson = {
    title: 'Wide Group',
    layout: 'flow',
    direction: 'TB',
    groups: [{ id: 'g', label: 'WWWWWWWWWWWWWW', step: 1, children: ['n1', 'n2'] }],
    nodes: [
      { id: 'n1', label: 'A', shape: 'rectangle', color: 'blue', step: 1 },
      { id: 'n2', label: 'B', shape: 'rectangle', color: 'blue', step: 1 },
    ],
    edges: [{ id: 'e', from: 'n1', to: 'n2', step: 1 }],
    steps: [{ id: 1, title: 'S', narration: 'N', focus: ['n1'] }],
  };
  const wideEls = lib.toSkeleton(wideGroupLesson, undefined, 'normal');
  const gBox = wideEls.find(el => el.id === 'g');
  const gTitle = wideEls.find(el => el.type === 'text' && el.customData?.dlOwner === 'g');
  assert.ok(gBox && gTitle, 'wide group box and title rendered');
  assert.ok(gTitle.x + gTitle.width <= gBox.x + gBox.width + 1, `wide group title stays inside box: ${gTitle.x + gTitle.width} <= ${gBox.x + gBox.width}`);

  const seqLesson = {
    title: 'Seq Multiline',
    layout: 'sequence',
    direction: 'LR',
    nodes: [
      { id: 'p1', label: 'Client', shape: 'rectangle', color: 'blue', step: 1 },
      { id: 'p2', label: 'Server', shape: 'rectangle', color: 'green', step: 1 },
    ],
    edges: [{ id: 'm1', from: 'p1', to: 'p2', label: 'Message\n跳转', step: 1 }],
    steps: [{ id: 1, title: 'S', narration: 'N', focus: ['p1'] }],
  };
  const seqNormal = lib.toSkeleton(seqLesson, undefined, 'normal');
  const arrow = seqNormal.find(el => el.id === 'm1');
  const msgLabel = seqNormal.find(el => el.type === 'text' && el.customData?.dlOwner === 'm1');
  assert.ok(arrow && msgLabel, 'sequence arrow and multiline label rendered');
  assert.ok(msgLabel.y + msgLabel.height <= arrow.y - 4, `sequence multiline label clears arrow: ${msgLabel.y + msgLabel.height} <= ${arrow.y - 4}`);

  // 4. sceneFontsReady: generated chars included, rejection does not mark loaded, timeout invalidates stale cache on late load.
  const cjkOnlyLesson = {
    title: '纯中文图',
    layout: 'flow',
    direction: 'LR',
    nodes: [{ id: 'a', label: '入口节点', shape: 'rectangle', color: 'blue', step: 1 }],
    edges: [],
    steps: [{ id: 1, title: '第一步', narration: '说明', focus: ['a'] }],
  };
  // Rejection must not mark characters loaded.
  loadBehavior = async (descriptor, sample) => {
    loads.push({ descriptor, sample });
    throw new Error('network failed');
  };
  const rejectedOk = await lib.sceneFontsReady(cjkOnlyLesson, 200, 'normal');
  assert.equal(rejectedOk, false, 'font load rejection reports not ready');
  assert.equal(lib.areSceneFontsLoaded(cjkOnlyLesson, 'normal'), false, 'failed load never marks chars loaded');
  assert.ok(loads[0].sample.includes('a') && loads[0].sample.includes('×'), 'generated parallel badge chars included even for CJK-only lesson');

  // Timeout -> stale fallback scene evicted automatically when late load finishes.
  let releaseLateLoad;
  nunitoLoadedWidth = false;
  loadBehavior = async (descriptor, sample) => {
    loads.push({ descriptor, sample });
    await new Promise(resolve => { releaseLateLoad = resolve; });
    nunitoLoadedWidth = true;
    return [];
  };
  const lateNotified = [];
  const off = lib.onSceneFontsLoaded(style => lateNotified.push(style));
  const timedOutOk = await lib.sceneFontsReady(wideGroupLesson, 20, 'normal');
  assert.equal(timedOutOk, false, 'slow font times out cleanly');
  const fallbackScene = lib.diagramElements(wideGroupLesson, 'main', 'normal');
  assert.equal(lib.hasDiagramScene(wideGroupLesson, 'main', 'normal'), true, 'fallback scene is usable immediately');
  const fallbackWidth = fallbackScene.find(el => el.type === 'text' && el.customData?.dlOwner === 'g').width;
  releaseLateLoad();
  await new Promise(resolve => setTimeout(resolve, 20));
  off();
  assert.deepEqual(lateNotified, ['normal'], 'late font load notifies listeners');
  assert.equal(lib.hasDiagramScene(wideGroupLesson, 'main', 'normal'), false, 'late font load evicts stale fallback scene');
  const rebuiltScene = lib.diagramElements(wideGroupLesson, 'main', 'normal');
  assert.notEqual(rebuiltScene, fallbackScene, 'rebuilt scene replaces stale fallback');
  assert.ok(fallbackWidth > 0 && rebuiltScene.find(el => el.type === 'text' && el.customData?.dlOwner === 'g').width > 0);

  // cancelOtherSceneFontWaits wakes slow old-style wait immediately.
  loadBehavior = async () => new Promise(() => {}); // hangs forever unless cancelled
  const tStart = Date.now();
  const waitHand = lib.sceneFontsReady({ ...cjkOnlyLesson, title: '全新慢标题' }, 5000, 'hand');
  setTimeout(() => lib.cancelOtherSceneFontWaits('normal'), 20);
  const handOk = await waitHand;
  assert.equal(handOk, false);
  assert.ok(Date.now() - tStart < 1000, 'switching font style wakes pending old-style wait immediately');

  // 5. Cache isolation between hand and normal scenes after fonts are ready.
  loadBehavior = async (descriptor, sample) => { loads.push({ descriptor, sample }); return []; };
  await lib.sceneFontsReady(lesson, 1000, 'hand');
  await lib.sceneFontsReady(lesson, 1000, 'normal');
  const cachedHand = lib.diagramElements(lesson, 'main', 'hand');
  const cachedNormal = lib.diagramElements(lesson, 'main', 'normal');
  assert.notEqual(cachedHand, cachedNormal);
  assert.equal(lib.diagramElements(lesson, 'main', 'hand'), cachedHand, 'hand cache remains intact');
  assert.equal(lib.diagramElements(lesson, 'main', 'normal'), cachedNormal, 'normal cache remains intact');

  console.log('通过：canvasFont 持久化、toSkeleton 字体/越框/时序防压线、缓存隔离与 sceneFontsReady 超时失效/取消等待');
} finally {
  await rm(temp, { recursive: true, force: true });
}
