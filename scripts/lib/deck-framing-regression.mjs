// Run the actual renderer and card camera operations with the module-player frame clock.
import assert from 'node:assert/strict';

export async function checkDeckFraming({ lib, lesson, makeApi, settle, tick }) {
  const point = lesson.steps.find(s => s.id === 7).points.find(p => p.id === 'point_07_03');
  const insets = { left: 0, top: 62, right: 600, bottom: 72 };
  const view = { width: 1440, height: 900, left: 8, right: 8, top: 62, bottom: 80 };
  const card = { x: 520.64, y: 80.52, width: 560, height: 405 };
  const visited = { preserveCamera: false, visitLesson: lesson, lesson };
  const errors = [];
  await lib.prepareDiagramScene(lesson, 'flow');
  lib.setViewInsets(insets);
  try {
    for (const scenario of ['same frame', 'next frame', 'superseded', 'gesture', 'failed plan', 'reentrant completion', 'same generation replacement', 'pure redraw']) {
      const api = makeApi();
      Object.assign(api.state, { width: view.width, height: view.height, offsetLeft: 0, offsetTop: 0 });
      const camera = () => [api.state.scrollX, api.state.scrollY, api.state.zoom.value];
      const start = (navigation, index, extra = {}) => lib.renderStep(api, lesson, 7, {
        diagramId: 'flow', camera: true, animate: false, cameraMinZoom: 0.6,
        semanticFrames: point.frames, focusOverride: point.focus, pointFrame: index, frameInsets: insets, navigation, ...extra,
      });
      const first = {}, next = scenario === 'same generation replacement' ? first : {};
      const results = [];
      let spent = 0, rechecks = 0, beforeFirstFrame, beforeFinish, stopNext;
      const mayAdjust = (navigation, remeasure) => lib.deckPanAllowed(visited, { api, navigation, remeasure });
      const frame = point.frames[scenario === 'same frame' ? 0 : 1];
      const project = id => lib.projectPopupFocus(api.getSceneElements(), [id], api.state, { left: 0, top: 0 });
      const measure = () => {
        if (spent || !mayAdjust(next, schedule)) return;
        const ids = [frame.anchor, ...frame.focus.filter(id => id !== frame.anchor && lesson.nodes.some(node => node.id === id))];
        const boxes = ids.map(project);
        const [scrollX, scrollY, zoom] = camera();
        const to = lib.deckFitBoxes(boxes, card, view, { scrollX, scrollY, zoom }, 0.35);
        if (to) { spent++; lib.deckMoveCamera(api, to); }
      };
      const schedule = () => { rechecks++; requestAnimationFrame(measure); };
      const stopFirst = start(first, 0);
      settle();
      try {
        if (scenario === 'same frame' || scenario === 'next frame') {
          stopNext = start(next, scenario === 'same frame' ? 0 : 1, {
            onPointFrames() { measure(); }, // Synchronous, before renderStep queues either framing rAF.
            onCameraDone(completed) { results.push(completed); },
          });
          beforeFirstFrame = { allowed: mayAdjust(next, schedule), spent, done: [...results] };
          tick(16); tick(16); tick(80);
          beforeFinish = mayAdjust(next, schedule);
          settle();
          const box = project(frame.anchor);
          const labels = api.elements.filter(e => e.type === 'text' && e.containerId === frame.anchor && !e.customData?.dlCodeName);
          assert.deepEqual(beforeFirstFrame, { allowed: false, spent: 0, done: [] }, 'synchronous card measure cannot take a registered primary');
          assert.equal(beforeFinish, false, 'the first camera write does not release the primary');
          assert.deepEqual(results, [true]);
          assert.equal(rechecks, 1, 'coalesce measurements until the actual completion');
          assert.ok(box.x >= 28 - 1 && box.x + box.width <= 812 + 1 && box.y >= 84 - 1 && box.y + box.height <= 828 + 1, JSON.stringify(box));
          assert.ok(labels.length && labels.every(e => e.fontSize * api.state.zoom.value >= 12 - 1e-6));
          if (scenario === 'next frame') assert.equal(spent, 1, 'reproject against the completed camera, then spend the visit allowance');
        } else if (scenario === 'superseded') {
          const stopOld = start(first, 0, { onCameraDone: v => results.push(['old', v]) });
          const oldAllowed = mayAdjust(first, schedule);
          stopNext = start(next, 1, { onCameraDone: v => results.push(['new', v]) });
          stopOld(); stopFirst(); // Late disposal of an earlier render must leave the replacement pending.
          const allowedDuring = [mayAdjust(first, schedule), mayAdjust(next, schedule)];
          settle();
          assert.deepEqual({ oldAllowed, allowedDuring, results, rechecks, oldReady: mayAdjust(first), newReady: mayAdjust(next) }, {
            oldAllowed: false, allowedDuring: [false,false], results: [['old',false],['new',true]], rechecks: 1, oldReady: false, newReady: true,
          });
        } else if (scenario === 'gesture' || scenario === 'failed plan') {
          if (scenario === 'failed plan') api.state.width = 0;
          stopNext = start(next, 1, { fitOverview: scenario === 'failed plan', onCameraDone: v => results.push(v) });
          const allowed = mayAdjust(next, schedule);
          if (scenario === 'gesture') {
            lib.cancelCamera(api);
            Object.assign(api.state, { scrollX: 123, scrollY: -456, zoom: {value: 0.8} });
          }
          const chosen = camera(); settle(); stopNext();
          assert.deepEqual({ allowed, results, rechecks, after: mayAdjust(next), camera: camera() },
            { allowed: false, results: [false], rechecks: 0, after: false, camera: chosen });
        } else if (scenario === 'pure redraw') {
          const before = camera();
          lib.deckPanCamera(api, { dx: 120, dy: 0 }, { reduceMotion: false });
          stopNext = lib.renderStep(api, lesson, 7, { diagramId: 'flow', animate: false, camera: false, navigation: next });
          settle();
          assert.deepEqual(camera(), before, 'pure redraw retains the existing shared-camera takeover');
        } else {
          let newerPending;
          start(first, 0, { onCameraDone(completed) {
            results.push(completed);
            stopNext = start(next, 1, { onCameraDone: v => results.push(v) });
            newerPending = !mayAdjust(next, schedule);
          }});
          mayAdjust(first, () => { throw Error('stale completion requested a measurement'); });
          settle();
          assert.deepEqual({ newerPending, results, rechecks, oldReady: mayAdjust(first), newReady: mayAdjust(next) },
            { newerPending: true, results: [true,true], rechecks: 1, oldReady: first === next, newReady: true });
        }
        console.log('PASS deck primary / '+scenario);
      } catch (error) {
        errors.push(new Error(scenario+': '+error.message, {cause:error}));
        console.error('FAIL deck primary / '+scenario+': '+error.message);
      } finally { stopNext?.(); stopFirst(); settle(); }
    }
    if (errors.length) throw new AggregateError(errors, 'deck primary ownership');
  } finally { lib.setViewInsets({}); }
}
