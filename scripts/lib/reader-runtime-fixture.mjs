// Exercise the App's own render, layout-effect and timer callbacks on a controlled reader body.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { isOverviewPoint } from '../../src/lib/lesson.mjs';

const main = readFileSync(new URL('../../src/main.tsx', import.meta.url), 'utf8');
function section(first, next) {
  const i = main.indexOf(first), j = main.indexOf(next, i);
  assert.ok(i >= 0 && j > i && main.lastIndexOf(first) === i, 'locate App reader code: ' + first);
  return main.slice(i, j);
}
const plan = section('  const pointFrameKey =', '  // Scene metadata');
const publish = section('        setPointPlan(previous', '\n      } : undefined');
const lifecycle = section('  const compactPopOpen =', '  const clearNarration =');
const restore = section('  React.useLayoutEffect(() => {\n    const pending = restoreNarrationScroll.current', '  React.useLayoutEffect(() => {\n    if (pop && !lesson');
const scroll = section('  const anchorDeckAt =', '  // 段落重排（卡片宽度变');
const ref = current => ({ current });

export function readerFixture() {
  const slots = [], pending = [], clears = [], smooth = [], picks = [], timers = new Map();
  let cursor = 0, serial = 0, now = 0;
  const same = (a,b) => a && b && a.length === b.length && a.every((v,i) => Object.is(v,b[i]));
  const hooks = {
    useRef(value) { const i = cursor++; return slots[i] ??= ref(value); },
    useState(value) {
      const cell = hooks.useRef(value);
      return [cell.current, update => { cell.current = typeof update === 'function' ? update(cell.current) : update; }];
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (!same(slots[i]?.deps, deps)) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useCallback(fn, deps) { return hooks.useMemo(() => fn, deps); },
    useLayoutEffect(fn, deps) {
      const i = cursor++;
      if (!same(slots[i]?.deps, deps)) pending.push({ i, deps, fn });
    },
  };
  const lesson = { nodes: [], edges: [], steps: [{ id: 2, points: ['p','mid','last'].map(id => ({ id, focus: [] })) }] };
  const sections = { p: 0, mid: 180, last: 440 };
  const body = {
    scrollTop: 0, scrollHeight: 900, clientHeight: 200, isConnected: true,
    querySelectorAll() { return Object.keys(sections).map(point => ({ dataset: { point } })); },
    querySelector(selector) {
      const id = selector.includes('data-point=') ? JSON.parse(selector.split('data-point=')[1].slice(0,-1))
        : selector.includes('last-of-type') ? 'last' : 'p';
      return Object.hasOwn(sections, id) ? { dataset: { point: id } } : null;
    },
    scrollTo(value) { if (value.behavior === 'smooth') smooth.push(value.top); else this.scrollTop = value.top; },
  };
  const env = {
    ...hooks, React: hooks, sessionId: ref('session'), sessionRevision: ref('r1'), readerScope: ref({ ownerId: 'one', streamId: 'stream' }),
    lesson, lessonRef: ref(lesson), activePoint: 'p', step: 2, diagram: 'main', compact: false, pop: {},
    sectionTop: (_body, point) => sections[point] ?? 0, readerOffset: s => s.scrollTop - sections[env.activePoint],
    normalPoints: points => (points ?? []).filter(point => !isOverviewPoint(point)), pickPointRef: ref((step, point) => picks.push({ step, point })),
    api: null, wrapRef: ref(null), popCardRef: ref({ isConnected: true }),
    performance: { now: () => now },
    window: {
      matchMedia: () => ({ matches: false }),
      setTimeout(fn, ms) { const id = ++serial; timers.set(id, { fn, ms }); return id; },
      clearTimeout(id) { if (id) clears.push(id); timers.delete(id); },
    },
  };
  for (const [name, value] of Object.entries({
    deckRef:true, deckGlideRef:null, deckAnchor:null, deckGlideTo:NaN, deckGlideInput:false,
    deckGlideTimer:0, deckScrollingUntil:0, deckProgTop:NaN, spyPointRef:null, spyTimer:0, spyPendingId:null,
    spyBottom:null, readerScrollRef:null, labelOnlyRef:false, restoredTopRef:null, stepRef:2, activePointRef:'p',
    diagramRef:'main', popInsetSide:'right', popPlacementKey:null, clickPan:null,
  })) env[name] = ref(value);
  const code = stripTypeScriptTypes(`function component() {
    ${plan}
    ${lifecycle}
    ${restore}
    ${scroll}
    return { frames: pointFrameList, publish(frames) { ${publish} }, restoreNarrationScroll, narrationScrollRef, clearReaderTimers };
  }`, { mode:'transform' });
  const component = new Function(...Object.keys(env), code + '\nreturn component();');
  function render() {
    cursor = 0;
    env.lessonRef.current = env.lesson; env.activePointRef.current = env.activePoint;
    env.stepRef.current = env.step; env.diagramRef.current = env.diagram;
    const result = component(...Object.values(env));
    for (const {i} of pending) slots[i]?.cleanup?.();
    for (const {i,fn,deps} of pending) slots[i] = { deps, cleanup: fn() };
    pending.length = 0;
    return result;
  }
  const first = render();
  first.narrationScrollRef.current = body;
  function navigate(point) {
    env.activePoint = point;
    first.restoreNarrationScroll.current = { key: env.step + ':' + point + ':' + env.diagram, top: 0 };
    render().publish([{ ids: [point] }]);
    return render();
  }
  const fire = id => { const t = timers.get(id); assert.ok(t, 'scheduled timer ' + id); timers.delete(id); t.fn(); };
  return { env, body, sections, smooth, picks, clears, timers, render, navigate, fire, time(value) { now = value; } };
}
