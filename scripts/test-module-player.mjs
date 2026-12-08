// Node-only: exercise the real renderer and player with a mocked canvas and frame clock.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';
import { checkAvoidanceGeometry } from './lib/avoidance-geometry-regression.mjs';
import { checkDeckFraming } from './lib/deck-framing-regression.mjs';
import { routeCardModule, checkRouteQuota } from './lib/route-quota-regression.mjs';
import { validateLesson } from '../src/lib/lesson.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'dl-module-player-'));
const oldFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('测试禁止网络请求'); };
try {
  const bundle = await rolldown({
    input: 'module-player-entry', platform: 'browser',
    onwarn(warning, warn) { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning); },
    plugins: [{
      name: 'module-player',
      resolveId(source) {
        if (source === 'module-player-entry' || source === 'route-quota-card.ts') return source;
        if ((source.endsWith('?url') || source.endsWith('?worker'))) return '\0url-stub';
      },
      load(id) {
        if (id === '\0url-stub') return "export default ''";
        if (id.endsWith('.css')) return '';
        if (id === 'route-quota-card.ts') return routeCardModule(root);
        if (id === 'module-player-entry') return ['player', 'deckPan', 'toSkeleton', 'moduleJump', 'popupPosition']
          .map(name => `export * from ${JSON.stringify(join(root, 'src/lib', name + '.ts'))};`).join('\n') + '\nexport { measureFrozenCard } from "route-quota-card.ts";';
      },
    }],
  });
  const output = join(temp, 'player.mjs');
  try { await bundle.write({ file: output, format: 'esm', codeSplitting: false }); }
  finally { await bundle.close(); }

  globalThis.devicePixelRatio = 1;
  globalThis.Element = class {};
  globalThis.Image = class {};
  globalThis.FontFace = class { status = 'loaded'; load() { return Promise.resolve(this); } };
  globalThis.window = Object.assign(Object.create(globalThis, { navigator: { value: globalThis.navigator, writable: true } }), {
    location: { origin: 'http://localhost', href: 'http://localhost' }, navigator: globalThis.navigator,
    devicePixelRatio: 1, addEventListener() {},
  });
  const ctx = { measureText(text) { return { width: Array.from(text).length * 16, actualBoundingBoxAscent: 16, actualBoundingBoxDescent: 4 }; }, canvas: {}, font: '' };
  globalThis.document = {
    documentElement: { style: {} },
    createElement() { return { style: {}, getContext() { return ctx; }, setAttribute() {}, appendChild() {}, remove() {} }; },
    addEventListener() {}, querySelector() { return null; },
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  // 跨图模块标签自 2026-11-10 起默认关闭；这里显式打开，继续检查其渲染与播放规则。
  globalThis.__dlModuleChips = true;
  const lib = await import(pathToFileURL(output).href);

  const diagrams = [{ id: 'module', title: '模块图', kind: 'module' }, { id: 'flow', title: '链路图', kind: 'detail' }];
  const target = { id: 'target', label: '目标模块', diagram: 'module', color: 'blue', step: 1 };
  const lesson = validateLesson({ title: '节点标签', diagrams, edges: [],
    nodes: [target, ...['a', 'b', 'c', 'd', 'e'].map(id => ({ id, label: id, diagram: 'flow', step: 1, ...(id === 'e' ? { module: 'target' } : {}) }))],
    steps: [{ id: 1, title: '步骤', focus: ['a'] }],
  });
  const groupLesson = validateLesson({ title: '分组标签', diagrams, edges: [],
    nodes: [target, ...['outside', 'inside1', 'inside2'].map(id => ({ id, label: id, diagram: 'flow', step: 1 }))],
    groups: [{ id: 'group', label: '线程池', children: ['inside1', 'inside2'], diagram: 'flow', module: 'target', parallel: { kind: 'pool', n: 8 }, step: 1 }],
    steps: [{ id: 1, title: '步骤', focus: ['outside'] }],
  });
  const interiorLesson = validateLesson({ title: '跳到内层组', diagrams, edges: [],
    nodes: [
      ...['member1', 'member2'].map(id => ({ id, label: id, diagram: 'module', step: 1 })),
      { id: 'source', label: '链路', diagram: 'flow', module: 'interior', step: 1 },
    ],
    groups: [{ id: 'interior', label: '线程池', children: ['member1', 'member2'], diagram: 'module', color: 'violet', style: 'dashed', step: 1 }],
    steps: [{ id: 1, title: '步骤', focus: ['source'] }],
  });
  await lib.prepareDiagramScenes(lesson);
  await lib.prepareDiagramScenes(groupLesson);
  await lib.prepareDiagramScenes(interiorLesson);

  const previousPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let now = 0, frameId = 0;
  const frames = new Map();
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  globalThis.requestAnimationFrame = fn => { frames.set(++frameId, fn); return frameId; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  const tick = ms => {
    now += ms;
    for (const id of [...frames.keys()]) {
      const fn = frames.get(id);
      if (fn) { frames.delete(id); fn(now); }
    }
  };
  const settle = () => {
    for (let i = 0; frames.size && i < 100; i++) tick(32);
    assert.equal(frames.size, 0, '动画应结束');
  };
  const makeApi = () => ({ elements: [], state: { width: 1180, height: 820, zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    getSceneElements() { return this.elements; }, getAppState() { return this.state; },
    updateScene(change) { if (change.elements) this.elements = change.elements; if (change.appState) Object.assign(this.state, change.appState); },
  });
  const byId = (api, id) => api.elements.find(el => el.id === id);
  for (const takeover of ['gesture', 'diagram']) {
    const api = makeApi();
    lib.deckPanCamera(api, { dx: 100, dy: 0 }, { reduceMotion: false });
    tick(32);
    const before = api.state.scrollX;
    assert.ok(before > 0, '避让已实际写入首帧');
    let stop;
    if (takeover === 'gesture') lib.cancelCamera(api);
    else stop = lib.renderStep(api, lesson, 1, { diagramId: 'module', animate: false, camera: true });
    tick(16);
    assert.equal(api.state.scrollX, before, '手势或另一张图的取景，在新镜头首帧前就取消旧避让');
    stop?.(); settle();
  }
  const chips = (api, owner) => api.elements.filter(el => el.customData?.dlModuleChip && el.customData.dlOwner === owner);
  const decor = (api, owner) => api.elements.filter(el => el.customData?.dlDecor && el.customData.dlOwner === owner);
  const style = el => [el.strokeWidth, el.strokeColor, el.backgroundColor];
  const hlStyle = (api, id) => lib.currentHighlightStyles(api)[id];
  const assertChips = (api, owner) => {
    const found = chips(api, owner);
    assert.ok(found.some(el => el.type === 'rectangle') && found.some(el => el.type === 'text'), `${owner} 应有标签底板和文字`);
    return found;
  };
  try {
    lib.setViewInsets({});
    const chapter = validateLesson(JSON.parse(await readFile('scripts/fixtures/authored-course.json', 'utf8')).lesson);
    window.matchMedia = () => ({ matches: false });
    await checkDeckFraming({ lib, lesson: chapter, makeApi, settle, tick });
    checkRouteQuota({ lib, lesson: chapter, makeApi, settle });
    checkAvoidanceGeometry({ lib, lesson: chapter, makeApi, settle });
    window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
    await lib.prepareDiagramScene(chapter, 'module');
    for (const [width, height] of [[1440, 900], [1024, 1366]]) {
      const overviewApi = makeApi();
      Object.assign(overviewApi.state, { width, height });
      let cleanup = lib.renderStep(overviewApi, chapter, 1, { diagramId: 'module', animate: false, camera: true, cameraMinZoom: 0.6 });
      settle();
      assert.ok(overviewApi.state.zoom.value >= 0.6, `${width}x${height} 整步大 focus 应至少 60%，实际 ${overviewApi.state.zoom.value}`);
      cleanup();
      cleanup = lib.renderStep(overviewApi, chapter, 1, { diagramId: 'module', animate: false, fitOverview: true, overviewMinZoom: 0.01, cameraMinZoom: 0.6 });
      settle();
      assert.ok(overviewApi.state.zoom.value < 0.6, '看全图绕过整步下限');
      const fullCamera = structuredClone(overviewApi.state);
      cleanup();
      overviewApi.state.zoom = { value: 0.9 };
      cleanup = lib.renderStep(overviewApi, chapter, 1, { diagramId: 'module', animate: false, restoreCamera: fullCamera, cameraMinZoom: 0.6 });
      settle();
      assert.equal(overviewApi.state.zoom.value, fullCamera.zoom.value, '镜头记忆恢复保持原缩放');
      cleanup();
      cleanup = lib.renderStep(overviewApi, chapter, 1, { diagramId: 'module', animate: false, camera: true });
      settle();
      assert.ok(overviewApi.state.zoom.value < 0.6, '未启用整步下限时保留原有取景（手机/子点等）');
      cleanup();
      console.log(`PASS whole-step camera ${width}x${height}: >=60%; full map ${fullCamera.zoom.value * 100}%`);
    }
    // 手机总览与焦点都使用卡片外的安全区；巨大高亮不能被最低缩放夹到卡片后面。
    const compactLesson = validateLesson({ title: 'compact 取景', edges: [],
      nodes: [{ id: 'large', label: '高亮主体', step: 1 }, { id: 'near', label: '可读节点', step: 1 }, { id: 'far', label: '远端节点', step: 1 }],
      steps: [{ id: 1, title: '完整高亮', focus: ['large'] }],
    });
    await lib.prepareDiagramScene(compactLesson, 'main');
    const scene = lib.diagramElements(compactLesson, 'main');
    const large = scene.find(el => el.id === 'large');
    const near = scene.find(el => el.id === 'near');
    const far = scene.find(el => el.id === 'far');
    Object.assign(large, { x: 0, y: 0, width: 1600, height: 1800 });
    Object.assign(near, { x: 100, y: 100, width: 240, height: 80 });
    Object.assign(far, { x: 3000, y: 2400, width: 240, height: 80 });
    for (const [width, height, insets] of [
      [393, 852, { top: 118, bottom: 398, left: 8, right: 8 }],
      [360, 780, { top: 118, bottom: 370, left: 8, right: 8 }],
      [852, 393, { top: 64, bottom: 62, left: 396, right: 8 }],
    ]) {
      const api = makeApi(); Object.assign(api.state, { width, height });
      lib.setViewInsets(insets);
      const assertVisible = (elements, label) => {
        const s = api.state, z = Number(s.zoom.value);
        for (const el of elements) {
          assert.ok((el.x + s.scrollX) * z >= insets.left - 0.1 && (el.x + el.width + s.scrollX) * z <= width - insets.right + 0.1
            && (el.y + s.scrollY) * z >= insets.top - 0.1 && (el.y + el.height + s.scrollY) * z <= height - insets.bottom + 0.1,
          `${width}x${height} ${label}: ${el.id} 超出卡片外可见区，zoom=${z}`);
        }
      };
      let stop = lib.renderStep(api, compactLesson, 1, { animate: false, fitOverview: true, overviewMinZoom: 0.01, overviewCenter: true, overviewPad: lib.EMBED_OVERVIEW_PAD, fitToViewport: true });
      settle();
      assert.ok(api.state.zoom.value < 0.6, 'compact 总览允许低于 60%');
      assertVisible(api.elements, '首屏'); stop();
      stop = lib.renderStep(api, compactLesson, 1, { animate: false, camera: true, fitToViewport: true });
      settle(); assertVisible([large], '大焦点');
      assert.ok(api.state.zoom.value < 0.3, '卡片外装不下时释放 30% 下限'); stop();
      stop = lib.renderStep(api, compactLesson, 1, { animate: false, camera: true, focusOverride: ['near'], fitToViewport: true });
      settle(); assertVisible([near], '小焦点');
      assert.ok(api.state.zoom.value >= 0.6, '装得下的主体继续保持可读缩放'); stop();
      console.log(`PASS compact camera ${width}x${height}: overview/large highlight visible; small subject readable`);
    }
    lib.setViewInsets({});
    // Real chapter subpoints: inspect every frame, including handoff endpoints/labels.
    for (const [width, height] of [[1440, 900], [1024, 1366]]) {
      lib.setViewInsets({ right: 372 });
      for (const [step, id] of [[1, 'point_01_03'], [3, 'point_03_01']]) {
        const point = chapter.steps.find(s => s.id === step).points.find(p => p.id === id);
        const pointApi = makeApi(); Object.assign(pointApi.state, { width, height });
        let plan;
        let stop = lib.renderStep(pointApi, chapter, step, { diagramId: 'module', animate: false, camera: true,
          focusOverride: point.focus, pointFrame: 0, onPointFrames: frames => { plan = frames; } });
        settle(); stop();
        assert.ok(pointApi.state.zoom.value * 20 >= 12 - 1e-6, `${id}: unreadable initial subpoint zoom=${pointApi.state.zoom.value}`);
        assert.ok(plan.length > 1, `${id}: large focus needs multiple readable views`);
        const zooms = [], seenSubjects = new Set();
        for (let index = 0; index < plan.length; index++) {
          stop = lib.renderStep(pointApi, chapter, step, { diagramId: 'module', animate: false, camera: true,
            focusOverride: point.focus, pointFrame: index });
          settle();
          const state = pointApi.state, zoom = state.zoom.value, frame = plan[index];
          zooms.push(Number((100 * zoom).toFixed(2)));
          const subjects = frame.ids.filter(id => chapter.nodes.some(node => node.id === id));
          assert.ok(subjects.some(id => !seenSubjects.has(id)), `${id}/${index}: every frame adds a readable subject`);
          subjects.forEach(id => seenSubjects.add(id));
          for (const target of frame.ids) {
            const owner = pointApi.elements.find(el => el.id === target);
            assert.ok(owner, `${id}/${index}: ${target} exists`);
            const subjects = pointApi.elements.filter(el => el.id === target || el.containerId === target || el.customData?.dlOwner === target)
              .filter(el => !el.customData?.dlModuleChip && !el.customData?.dlDecor);
            for (const el of subjects) {
              if (el.type === 'text' && el.containerId && chapter.nodes.some(n => n.id === el.containerId) && !el.customData?.dlCodeName)
                assert.ok(el.fontSize * zoom >= 12 - 1e-6, `${id}/${index} ${el.id}: label=${el.fontSize * zoom}px`);
              for (const [x, y] of el.points ?? [[0, 0], [el.width, el.height]]) {
                const sx = (el.x + x + state.scrollX) * zoom, sy = (el.y + y + state.scrollY) * zoom;
                assert.ok(sx >= 28 - 1 && sx <= width - 372 - 28 + 1 && sy >= 84 - 1 && sy <= height - 28 + 1,
                  `${id}/${index} ${el.id}: clipped at ${sx},${sy}`);
              }
            }
          }
          stop();
        }
        const edgeIds = point.focus.filter(id => chapter.edges.some(edge => edge.id === id));
        assert.ok(edgeIds.length > 0, '合成子点必须覆盖实际交接边');
        for (const edgeId of edgeIds) {
          const edge = chapter.edges.find(e => e.id === edgeId);
          const complete = plan.some(frame => [edgeId, edge.from, edge.to].every(id => frame.ids.includes(id)));
          const endpoints = [edge.from, edge.to].every(id => plan.some(frame => frame.ids.includes(id)));
          assert.ok(complete || endpoints,
            `${id}: handoff ${edgeId} still needs both readable endpoints`);
        }
        console.log(`PASS subpoint ${width}x${height} ${id}: ${plan.length} frames, zooms=${zooms.join(',')}%; ${plan.filter(f=>f.label.includes('来路')).length} split handoffs`);
      }
    }
    // Popup placement may switch sides between animation frames. Actual camera
    // obstruction still changes, while the planned subjects and indices stay fixed.
    {
      const point = chapter.steps[0].points.find(p => p.id === 'point_01_03');
      const api = makeApi(), frameInsets = { right: 380, bottom: 72, top: 0, left: 0 };
      const plans = [];
      const visit = (index, insets) => {
        lib.setViewInsets(insets);
        const stop = lib.renderStep(api, chapter, 1, { diagramId: 'module', animate: false, camera: true,
          focusOverride: point.focus, pointFrame: index, frameInsets, onPointFrames: plan => plans.push(plan) });
        settle(); stop();
        return structuredClone(api.state);
      };
      const initial = visit(0, frameInsets);
      visit(1, { bottom: 320 });
      const returned = visit(0, { left: 380, bottom: 72 });
      const subjects = plan => plan.map(frame => ({ ids: frame.ids, label: frame.label, zoom: frame.zoom }));
      assert.ok(plans[0].length > 1);
      assert.deepEqual(subjects(plans[1]), subjects(plans[0]), '弹框移到底部不能隐式重排取景');
      assert.deepEqual(subjects(plans[2]), subjects(plans[0]), '返回保留原取景主体、顺序与总数');
      assert.notEqual(returned.scrollX, initial.scrollX, '镜头仍使用弹框实际所在一侧的占位');
      console.log('PASS popup frame plan: stable subjects across right/bottom/left occupancy; camera uses actual insets');
    }
    lib.setViewInsets({});
    const api = makeApi();
    const base = new Map(lib.diagramElements(lesson, 'flow').map(el => [el.id, el]));
    let stop = lib.renderStep(api, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['a', 'b', 'c', 'd'] });
    const nodeChips = assertChips(api, 'e');
    lib.setSceneTheme(api, 'light');
    assert.equal(byId(api, 'a').strokeWidth, base.get('a').strokeWidth);
    assert.ok(nodeChips.every(el => el.opacity === 100));
    stop();

    stop = lib.renderStep(api, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['a'] });
    lib.setSceneTheme(api, 'light');
    assert.equal(byId(api, 'a').opacity, 100);
    assert.equal(byId(api, 'e').opacity, 100);
    assert.ok(chips(api, 'e').every(el => el.opacity === 100), '节点标签跟随非焦点节点调暗');
    stop();

    stop = lib.renderStep(api, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['e'] });
    assert.equal(byId(api, 'e').opacity, 100);
    assert.equal(byId(api, 'a').opacity, 100);
    assert.ok(chips(api, 'e').every(el => el.opacity === 100), '节点标签跟随焦点节点全亮');
    for (const chip of chips(api, 'e')) {
      assert.deepEqual(style(chip), style(base.get(chip.id)), '标签自身不获得选中描边或底色');
      assert.equal(!!chip.customData?.dlHighlight, false, '标签不是独立高亮');
    }
    stop();

    const chipId = nodeChips.find(el => el.type === 'rectangle').id;
    stop = lib.renderStep(api, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: [chipId] });
    assert.ok(api.elements.every(el => el.opacity === 100));
    stop();

    lib.setSceneTheme(api, 'light');
    const groupApi = makeApi();
    const groupBase = new Map(lib.diagramElements(groupLesson, 'flow').map(el => [el.id, el]));
    stop = lib.renderStep(groupApi, groupLesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['outside'] });
    assertChips(groupApi, 'group');
    lib.setSceneTheme(groupApi, 'dark');
    assert.equal(byId(groupApi, 'group').opacity, 100);
    assert.ok(chips(groupApi, 'group').every(el => el.opacity === 100), '分组标签在夜间跟随所属分组调暗');
    assert.ok(decor(groupApi, 'group').length > 0 && decor(groupApi, 'group').every(el => el.opacity === 100), '并行装饰随分组调暗');
    assert.ok(decor(groupApi, 'group').some(el => el.type === 'text' && el.text === '×8'), '显式数量的文字也随分组调暗');
    stop();
    stop = lib.renderStep(groupApi, groupLesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['group'] });
    assert.equal(byId(groupApi, 'group').opacity, 100);
    assert.ok(chips(groupApi, 'group').every(el => el.opacity === 100));
    for (const chip of chips(groupApi, 'group')) assert.deepEqual(style(chip), style(groupBase.get(chip.id)));
    assert.ok(decor(groupApi, 'group').every(el => el.opacity === 100));
    for (const el of decor(groupApi, 'group')) assert.deepEqual(style(el), style(groupBase.get(el.id)), '装饰不会独立获得高亮样式');
    stop();
    lib.setSceneTheme(groupApi, 'light');

    window.matchMedia = () => ({ matches: false });
    const fadeApi = makeApi();
    stop = lib.renderStep(fadeApi, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['a'] });
    lib.setSceneTheme(fadeApi, 'light'); settle(); stop();
    stop = lib.renderStep(fadeApi, lesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['a'], appearIds: new Set(['e']) });
    assert.equal(byId(fadeApi, 'e').opacity, 0);
    assert.ok(chips(fadeApi, 'e').every(el => el.opacity === 0), '新增节点与标签一起从零渐入');
    tick(64);
    const midway = byId(fadeApi, 'e').opacity;
    assert.ok(midway > 0 && midway < 100);
    assert.ok(chips(fadeApi, 'e').every(el => el.opacity === midway), '渐入帧与所属节点同步');
    settle();
    assert.equal(byId(fadeApi, 'e').opacity, 100);
    assert.ok(chips(fadeApi, 'e').every(el => el.opacity === 100));
    stop();
    lib.setSceneTheme(fadeApi, 'light'); settle();

    const groupFade = makeApi();
    stop = lib.renderStep(groupFade, groupLesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['outside'] });
    lib.setSceneTheme(groupFade, 'light'); settle(); stop();
    stop = lib.renderStep(groupFade, groupLesson, 1, { diagramId: 'flow', animate: false, focusOverride: ['outside'], appearIds: new Set(['group']) });
    assert.equal(byId(groupFade, 'group').opacity, 0);
    assert.ok(chips(groupFade, 'group').every(el => el.opacity === 0), '新增分组与标签一起从零渐入');
    assert.ok(decor(groupFade, 'group').length > 0 && decor(groupFade, 'group').every(el => el.opacity === 0), '并行装饰随新增分组渐入');
    assert.ok(decor(groupFade, 'group').some(el => el.type === 'text' && el.text === '×8'), '数量文字参与渐入');
    tick(64);
    assert.ok(byId(groupFade, 'group').opacity > 0 && byId(groupFade, 'group').opacity < 100);
    assert.ok(chips(groupFade, 'group').every(el => el.opacity === byId(groupFade, 'group').opacity));
    assert.ok(decor(groupFade, 'group').every(el => el.opacity === byId(groupFade, 'group').opacity), '渐入中间帧保持同步');
    settle();
    assert.ok(chips(groupFade, 'group').every(el => el.opacity === 100));
    assert.ok(decor(groupFade, 'group').every(el => el.opacity === 100));
    stop();
    lib.setSceneTheme(groupFade, 'light'); settle();

    const targetApi = makeApi();
    const targetBase = lib.diagramElements(lesson, 'module').find(el => el.id === 'target');
    stop = lib.renderStep(targetApi, lesson, 1, { diagramId: 'module', animate: false, focusOverride: ['target'] });
    assert.equal(byId(targetApi, 'target').strokeWidth, targetBase.strokeWidth, '普通焦点覆盖整张图时保持总览样式');
    stop();
    window.location.search = '?sel=stroke';
    const completed = [];
    stop = lib.renderStep(targetApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => completed.push(['camera', done]), onFlashDone: done => {
        assert.equal(byId(targetApi, 'target').strokeWidth, targetBase.strokeWidth, '回调前画布仍是原描边');
        assert.equal(hlStyle(targetApi, 'target').strokeWidth, 4, '高亮回调前叠加层描边已到终值');
        completed.push(['flash', done]);
      } });
    assert.equal(byId(targetApi, 'target').strokeWidth, targetBase.strokeWidth);
    assert.equal(hlStyle(targetApi, 'target').strokeWidth, 4, '标签跳转可高亮只有一个目标的图');
    assert.notEqual(hlStyle(targetApi, 'target').strokeColor, targetBase.strokeColor);
    const targetStyle = [hlStyle(targetApi, 'target').strokeWidth, hlStyle(targetApi, 'target').strokeColor];
    assert.deepEqual(completed, [['flash', true]], '高亮同步完成，只需等待镜头');
    assert.ok(frames.size, '镜头仍需动画帧');
    for (let i = 0; frames.size && i < 80; i++) {
      tick(16);
      assert.deepEqual([hlStyle(targetApi, 'target').strokeWidth, hlStyle(targetApi, 'target').strokeColor], targetStyle, '镜头运动期间叠加层保持常亮');
      assert.equal(byId(targetApi, 'target').strokeWidth, targetBase.strokeWidth, '镜头运动期间画布描边不变');
    }
    assert.equal(frames.size, 0);
    assert.deepEqual(completed, [['flash', true], ['camera', true]], '镜头独立完成');
    stop(); stop(); tick(1000);
    assert.deepEqual(completed, [['flash', true], ['camera', true]], '正常完成后的 cleanup 不重复报告');

    const interrupted = [], interruptedApi = makeApi();
    stop = lib.renderStep(interruptedApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => interrupted.push(['camera', done]), onFlashDone: done => interrupted.push(['flash', done]) });
    tick(16); tick(16); tick(64);
    assert.deepEqual(interrupted, [['flash', true]], '中途 cleanup 前只有镜头尚未完成');
    stop();
    assert.deepEqual(interrupted, [['flash', true], ['camera', false]], '中途 cleanup 只报告镜头未完成');
    tick(1000); stop();
    assert.deepEqual(interrupted, [['flash', true], ['camera', false]], '取消后无迟到的完成回调');

    const handoff = [], handoffApi = makeApi();
    stop = lib.renderStep(handoffApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => handoff.push(['camera', done]), onFlashDone: done => handoff.push(['flash', done]) });
    tick(16); tick(16); tick(64);
    lib.cancelCamera(handoffApi);
    assert.deepEqual(handoff, [['flash', true], ['camera', false]], '手势接管只取消镜头');
    settle();
    assert.equal(hlStyle(handoffApi, 'target').strokeWidth, 4, '手势接管后叠加层高亮保持常亮');
    assert.equal(byId(handoffApi, 'target').strokeWidth, targetBase.strokeWidth);
    assert.deepEqual(handoff, [['flash', true], ['camera', false]], '手势接管后不重复回调');
    stop();

    window.location.search = '?sel=fill';
    const fillDone = [], fillApi = makeApi();
    stop = lib.renderStep(fillApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => fillDone.push(['camera', done]), onFlashDone: done => fillDone.push(['flash', done]) });
    assert.deepEqual(fillDone, [['flash', true]], 'B 模式无需闪烁，立即报告完成');
    assert.equal(byId(fillApi, 'target').strokeWidth, targetBase.strokeWidth);
    assert.notEqual(byId(fillApi, 'target').backgroundColor, targetBase.backgroundColor, 'B 模式立即加深底色');
    settle();
    assert.deepEqual(fillDone, [['flash', true], ['camera', true]], 'B 模式的镜头独立完成');
    stop();
    assert.deepEqual(fillDone, [['flash', true], ['camera', true]]);

    window.location.search = '?sel=stroke';
    window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
    const reducedDone = [], reducedApi = makeApi();
    stop = lib.renderStep(reducedApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => reducedDone.push(['camera', done]), onFlashDone: done => reducedDone.push(['flash', done]) });
    assert.deepEqual(reducedDone, [['flash', true]], 'reduced-motion 无需闪烁，立即报告完成');
    assert.equal(hlStyle(reducedApi, 'target').strokeWidth, 4, 'reduced-motion 叠加层立即高亮目标');
    assert.equal(byId(reducedApi, 'target').strokeWidth, targetBase.strokeWidth);
    tick(16); tick(16);
    assert.deepEqual(reducedDone, [['flash', true], ['camera', true]], 'reduced-motion 镜头两帧准备后直接完成');
    assert.equal(frames.size, 0);
    stop();
    assert.deepEqual(reducedDone, [['flash', true], ['camera', true]]);

    window.matchMedia = () => ({ matches: false });

    const timers = {
      next: 0, pending: new Map(),
      setTimeout(callback, delay) { assert.equal(delay, 5000); const id = ++this.next; this.pending.set(id, callback); return id; },
      clearTimeout(id) { assert.ok(this.pending.delete(id), '屏障完成时清理超时'); },
    };
    const flushPromises = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
    const gate = lib.createModuleJump(timers), gatedApi = makeApi();
    let currentGate = gate, version = 1;
    const applied = [], gateEvents = [];
    const refresh = id => lib.waitForModuleJumps(() => currentGate, () => version === id).then(valid => {
      if (valid) applied.push(id);
      return valid;
    });
    const beforeCamera = refresh(1);
    stop = lib.renderStep(gatedApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => { gateEvents.push(['camera', done]); if (done && currentGate === gate) gate.completeCamera(); },
      onFlashDone: done => { gateEvents.push(['flash', done]); if (done && currentGate === gate) gate.completeFlash(); } });
    const gateStyle = [hlStyle(gatedApi, 'target').strokeWidth, hlStyle(gatedApi, 'target').strokeColor];
    assert.deepEqual(gateEvents, [['flash', true]], '高亮同步完成');
    assert.equal(gate.flashDone, true);
    await flushPromises();
    assert.deepEqual(applied, [], '目标尚未取景时实时更新必须等待');
    assert.equal(gate.cameraDone, false);
    version = 2;
    const duringCamera = refresh(2);
    await flushPromises();
    assert.deepEqual(applied, [], '镜头未完成时新更新仍须等待');
    for (let i = 0; !gate.cameraDone && i < 80; i++) {
      tick(16);
      assert.deepEqual([hlStyle(gatedApi, 'target').strokeWidth, hlStyle(gatedApi, 'target').strokeColor], gateStyle, '等待期间叠加层保持常亮');
    }
    assert.equal(gate.cameraDone, true);
    assert.equal(gate.done, true, '镜头完成后立即释放屏障');
    assert.equal(frames.size, 0);
    assert.deepEqual(await Promise.all([beforeCamera, duringCamera]), [false, true], '只应用最新的等待中更新');
    assert.deepEqual(applied, [2]);
    assert.deepEqual(gateEvents, [['flash', true], ['camera', true]]);
    assert.equal(hlStyle(gatedApi, 'target').strokeWidth, 4);
    assert.equal(byId(gatedApi, 'target').strokeWidth, targetBase.strokeWidth);
    assert.equal(timers.pending.size, 0);
    stop();

    const cancelledGate = lib.createModuleJump(timers), cancelledApi = makeApi(), cancelEvents = [];
    currentGate = cancelledGate;
    let cancelledApplied = false;
    const cancelledRefresh = lib.waitForModuleJumps(() => currentGate, () => true).then(valid => { cancelledApplied = valid; });
    stop = lib.renderStep(cancelledApi, lesson, 1, { diagramId: 'module', animate: true, camera: true, focusOverride: ['target'], forceHighlight: true,
      onCameraDone: done => { cancelEvents.push(['camera', done]); if (done && currentGate === cancelledGate) cancelledGate.completeCamera(); },
      onFlashDone: done => { cancelEvents.push(['flash', done]); if (done && currentGate === cancelledGate) cancelledGate.completeFlash(); } });
    assert.deepEqual(cancelEvents, [['flash', true]], '取消前高亮已同步完成');
    tick(16); tick(16); tick(64);
    await flushPromises();
    assert.equal(cancelledApplied, false);
    currentGate = null; cancelledGate.cancel(); lib.cancelCamera(cancelledApi);
    await cancelledRefresh;
    assert.equal(cancelledApplied, true, '用户接管后更新立刻继续');
    assert.equal(cancelledGate.cameraDone, false, '取消屏障不伪称镜头完成');
    assert.equal(cancelledGate.flashDone, true, '取消屏障保留已完成的高亮状态');
    assert.deepEqual(cancelEvents, [['flash', true], ['camera', false]], '接管时镜头回调报告中断');
    stop(); tick(1000); stop();
    assert.deepEqual(cancelEvents, [['flash', true], ['camera', false]], '取消后没有重复或迟到的回调');
    assert.equal(timers.pending.size, 0);

    const groupTarget = makeApi();
    const baseGroup = lib.diagramElements(interiorLesson, 'module').find(el => el.id === 'interior');
    assert.equal(baseGroup.customData?.dlInterior, true);
    assert.equal(baseGroup.strokeColor, 'transparent', '未选中内层组没有描边');
    assert.equal(baseGroup.strokeStyle, 'solid', '组不画虚线');
    const initialCount = lib.diagramElements(interiorLesson, 'module').length;
    window.location.search = '?sel=stroke';
    stop = lib.renderStep(groupTarget, interiorLesson, 1, { diagramId: 'module', animate: true, focusOverride: ['interior'], forceHighlight: true });
    assert.equal(groupTarget.elements.length, initialCount, '选中只改组自身，不添加图形或光晕');
    assert.equal(byId(groupTarget, 'interior').strokeColor, 'transparent', '画布保留内层组透明描边');
    assert.equal(byId(groupTarget, 'interior').strokeStyle, 'solid');
    assert.equal(byId(groupTarget, 'interior').strokeWidth, baseGroup.strokeWidth);
    assert.equal(hlStyle(groupTarget, 'interior').strokeWidth, 4);
    assert.notEqual(hlStyle(groupTarget, 'interior').strokeColor, 'transparent', '叠加层为内层组提供可见描边');
    assert.equal(byId(groupTarget, 'interior').backgroundColor, baseGroup.backgroundColor);
    const groupStyle = hlStyle(groupTarget, 'interior');
    assert.equal(frames.size, 0, '内层组高亮不请求闪烁帧');
    tick(16); tick(1000);
    assert.deepEqual(hlStyle(groupTarget, 'interior'), groupStyle, '内层组叠加层描边保持常亮');
    lib.setSceneTheme(groupTarget, 'dark');
    assert.equal(byId(groupTarget, 'interior').strokeColor, 'transparent');
    assert.notEqual(hlStyle(groupTarget, 'interior').strokeColor, 'transparent', '切到夜间后叠加层组描边仍可见');
    stop();

    window.location.search = '?sel=fill';
    stop = lib.renderStep(groupTarget, interiorLesson, 1, { diagramId: 'module', animate: true, focusOverride: ['interior'], forceHighlight: true });
    assert.equal(byId(groupTarget, 'interior').strokeColor, 'transparent', 'B 模式不为内层组添加画布描边');
    assert.equal(byId(groupTarget, 'interior').strokeWidth, baseGroup.strokeWidth);
    assert.notEqual(hlStyle(groupTarget, 'interior').strokeColor, 'transparent', 'B 模式叠加层仍给内层组可见描边');
    assert.notEqual(byId(groupTarget, 'interior').backgroundColor, baseGroup.backgroundColor, 'B 模式高亮组底色');
    assert.equal(frames.size, 0, 'B 模式不闪烁');
    stop();

    window.location.search = '?sel=stroke';
    window.matchMedia = query => ({ matches: query === '(prefers-reduced-motion: reduce)' });
    stop = lib.renderStep(groupTarget, interiorLesson, 1, { diagramId: 'module', animate: true, focusOverride: ['interior'], forceHighlight: true });
    assert.equal(byId(groupTarget, 'interior').strokeColor, 'transparent');
    assert.equal(byId(groupTarget, 'interior').strokeWidth, baseGroup.strokeWidth);
    assert.notEqual(hlStyle(groupTarget, 'interior').strokeColor, 'transparent');
    assert.equal(hlStyle(groupTarget, 'interior').strokeWidth, 4);
    assert.equal(frames.size, 0, 'reduced-motion 时内层组直接高亮，不闪烁');
    stop();
    stop = lib.renderStep(groupTarget, interiorLesson, 1, { diagramId: 'module', animate: false, focusOverride: ['interior'] });
    assert.equal(byId(groupTarget, 'interior').strokeColor, 'transparent', '普通总览恢复内层组原样');
    stop();
  } finally {
    if (previousPerformance) Object.defineProperty(globalThis, 'performance', previousPerformance);
  }
  console.log('test-module-player OK：标签调暗与渐入、焦点排除、目标常亮、同步回调和实时更新屏障');
} finally {
  globalThis.fetch = oldFetch;
  await rm(temp, { recursive: true, force: true });
}
