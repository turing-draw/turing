import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { templateFrames } from '../fixtures/semantic-frames.mjs';

// Bundle the actual frozen-card decision, including the quota check and expenditure.
// Its inputs come from the controlled canvas. The test never constructs a quota key.
export async function routeCardModule(root) {
  const main = await readFile(join(root, 'src/main.tsx'), 'utf8');
  const section = (start, end) => {
    const at = main.indexOf(start), until = main.indexOf(end, at);
    assert.ok(at >= 0 && until > at && main.lastIndexOf(start) === at, 'locate frozen-card code: ' + start);
    return main.slice(at, until);
  };
  const boxes = section('function deckFocusBoxes(', '\n}');
  const decision = section('const avoidable = !!own', 'placement = check.visible');
  return `
    import { deckPanAllowed, deckPanOut, deckPanCamera, deckFitBoxes, deckMoveCamera } from ${JSON.stringify(join(root, 'src/lib/deckPan.ts'))};
    import { projectPopupFocus, popupIntersects } from ${JSON.stringify(join(root, 'src/lib/popupPosition.ts'))};
    import * as player from ${JSON.stringify(join(root, 'src/lib/player.ts'))};
    import { POINT_LABEL_PX } from ${JSON.stringify(join(root, 'src/lib/pointFraming.ts'))};
    const { cameraViewport } = player;
    ${boxes}
    }
    export function measureFrozenCard({ api, lesson, frame, pointFrameList, navTick, cameraNavigation,
      activePoint, pointFocus, deckMovedRef, deckVisitRef, freezeKey, view, frozen }) {
      const elements = api.getSceneElements(), state = api.getAppState(), wr = { left: 0, top: 0 };
      const focus = frame.focus ?? pointFocus, anchorIds = frame.ids, own = projectPopupFocus(elements, focus, state, wr);
      const check = { visible: true }, size = { width: frozen.width, height: frozen.height }, pop = {};
      const preserveCamera = { current: false }, deckVisitLesson = { current: lesson };
      const deckUserCam = { current: 0 }, deckPointSeen = { current: { at: 1 } };
      const schedule = () => { throw Error('expected a completed primary camera'); };
      let panned = false;
      ${decision}
      return panned;
    }`;
}

export function checkRouteQuota({ lib, lesson, makeApi, settle }) {
  const point = lesson.steps.find(step => step.id === 7).points.find(p => p.id === 'point_07_03');
  const api = makeApi(), view = { width: 1440, height: 900, top: 62, bottom: 80 };
  Object.assign(api.state, { width: view.width, height: view.height, offsetLeft: 0, offsetTop: 0 });
  const insets = { left: 0, right: 600, top: 62, bottom: 72 };
  const card = {
    api, lesson, activePoint: point.id, deckVisitRef: { current: 2 }, deckMovedRef: { current: null },
    freezeKey: '7:flow::1440x900:62:80:', view, frozen: { x: 520.64, y: 80.52, width: 560, height: 405 },
  };
  const camera = () => ({ scrollX: api.state.scrollX, scrollY: api.state.scrollY, zoom: { value: api.state.zoom.value } });
  let stop, navTick = 0;
  function enter(index) {
    stop?.();
    const navigation = {}, completed = [];
    let frames;
    const generation = ++navTick;
    stop = lib.renderStep(api, lesson, 7, {
      diagramId: 'flow', camera: true, animate: false, cameraMinZoom: 0.6, frameInsets: insets,
      semanticFrames: templateFrames, focusOverride: point.focus, pointFrame: index, navigation,
      onPointFrames(list) { frames = list; }, onCameraDone(result) { completed.push(result); },
    });
    settle();
    assert.deepEqual(completed, [true], 'primary completed before measuring the frozen card');
    assert.deepEqual(frames[index].ids, [templateFrames[index].anchor]);
    const measure = () => lib.measureFrozenCard({ ...card, navTick: generation, cameraNavigation: navigation, pointFrameList: frames, frame: frames[index] });
    return { primary: camera(), measure };
  }

  lib.setViewInsets(insets);
  try {
    enter(0);
    const forward = enter(1);
    assert.equal(forward.measure(), true, 'first forward visit uses the card allowance');
    settle();
    const expected = camera();
    assert.notDeepEqual(expected, forward.primary, 'forward avoidance must actually move the camera');

    // Recreate the original overlap on each scroll measurement in the same navigation.
    const spent = card.deckMovedRef.current;
    for (let i = 0; i < 3; i++) {
      api.updateScene({ appState: forward.primary });
      assert.equal(forward.measure(), false, 'repeated measurements cannot spend the same allowance twice');
      settle();
      assert.deepEqual(camera(), forward.primary);
      assert.equal(card.deckMovedRef.current, spent);
    }
    api.updateScene({ appState: expected });
    console.log('PASS route quota / repeated scroll measurements');

    const third = enter(2);
    third.measure(); settle();
    const back = enter(1);
    assert.deepEqual(back.primary, forward.primary, 'the returning primary recreates the forward overlap');
    const claimed = back.measure(); settle();
    console.log('ROUTE_QUOTA_RETURN ' + JSON.stringify({ primary: back.primary, forward: expected, returned: camera(), claimed }));
    assert.equal(claimed, true, 'completed return must reclaim the frozen-card allowance');
    assert.deepEqual(camera(), expected, 'return restores the exact forward camera');
    console.log('PASS route quota / completed return');
  } finally { stop?.(); settle(); lib.setViewInsets({}); }
}
