import assert from 'node:assert/strict';

// Frozen-card measurements use the authored lesson and its real frame plan. The three
// PC fits are 221 (820), 218 (context) and 496 (summary). Rectangles are canvas CSS px.
const cases = [
  {
    name: 'authored-820', size: [820, 1180], insets: [0, 0, 70, 448], safe: [28, 792, 84, 732],
    point: 'point_07_03', index: 1, card: [164, 70.48000000000002, 492, 288],
    primary: [-3364.5555555555557, -2979.8333333333335, 0.7200000000000001],
    boxes: [[283.28,369.48,253.44,77.04], [-64.48,-1395,161.28,59.04], [1038.56,1360.92,373.68,149.76]],
    anchors: ['station_055'],
  },
  {
    name: 'context-1440', size: [1440, 900], insets: [0, 600, 62, 72], safe: [28, 812, 84, 828],
    point: 'point_04_01', index: 1, card: [140, 62.48000000000002, 560, 335],
    primary: [16.5, -1780.875, 0.6], boxes: [[45.3,212.775,749.4,486.45]],
    anchors: ['station_027', 'station_028'],
  },
  {
    name: 'summary-1024', size: [1024, 1366], insets: [0, 0, 70, 448], safe: [28, 996, 84, 918],
    point: 'point_17_04', index: 3, card: [261.99999999999994, 70.48000000000002, 500, 372],
    primary: [-4206.166666666667, -6832.166666666666, 0.6], boxes: [[373.7,111.7,276.6,778.6]],
    anchors: ['station_108', 'station_119'],
  },
  {
    name: 'accepted-1440', size: [1440, 900], insets: [0, 600, 62, 72], safe: [28, 812, 84, 828],
    point: 'point_07_03', index: 1, card: [520.64, 80.52, 560, 405], anchors: ['station_055'],
    accepted: [-3425.777777777778, -2913.166666666667, 0.7200000000000001],
  },
  {
    // Controlled overlap at the card's left edge. The accepted camera is the 1024×768
    // authored-course frame-07 result, separate from the portrait summary regression.
    name: 'accepted-1024', size: [1024, 768], insets: [0, 540, 70, 72], safe: [28, 456, 84, 696],
    point: 'point_07_03', index: 1, card: [342.64, 70, 500, 405], anchors: ['station_055'],
    accepted: [-3673, -3004.8333333333335, 0.7200000000000001],
  },
];

function near(actual, expected, label) {
  assert.equal(actual.length, expected.length, label);
  actual.forEach((n, i) => assert.ok(Math.abs(n - expected[i]) < 1e-8,
    `${label} [${i}]: ${n} vs ${expected[i]}`));
}

export function checkAvoidanceGeometry({ lib, lesson, makeApi, settle }) {
  const failures = [];
  for (const c of cases) {
    const [width, height] = c.size, [left, right, top, bottom] = c.insets;
    const insets = { left, right, top, bottom };
    const step = lesson.steps.find(s => s.points?.some(p => p.id === c.point));
    const point = step.points.find(p => p.id === c.point);
    const api = makeApi(), navigation = {}, done = [];
    Object.assign(api.state, { width, height, offsetLeft: 0, offsetTop: 0 });
    const camera = () => [api.state.scrollX, api.state.scrollY, api.state.zoom.value];
    const project = ids => lib.projectPopupFocus(api.elements, ids, api.state, { left: 0, top: 0 });
    let frames, stop;
    try {
      lib.setViewInsets(insets);
      stop = lib.renderStep(api, lesson, step.id, {
        diagramId: 'flow', camera: true, animate: false, cameraMinZoom: 0.6,
        navigation, frameInsets: insets, pointFrame: c.index, focusOverride: point.focus,
        semanticFrames: point.frames, onCameraDone: ok => done.push(ok), onPointFrames: value => { frames = value; },
      });
      settle();
      assert.deepEqual(done, [true]);
      const frame = frames[c.index], primary = camera();
      assert.deepEqual(frame.ids, c.anchors);
      if (c.primary) {
        near(primary, c.primary, 'measured primary camera');
        const ids = [frame.ids, ...(frame.focus ?? [])
          .filter(id => !frame.ids.includes(id) && lesson.nodes.some(node => node.id === id)).map(id => [id])];
        assert.equal(ids.length, c.boxes.length);
        ids.forEach((group, i) => {
          const box = project(group);
          near([box.x, box.y, box.width, box.height], c.boxes[i], 'measured fit input ' + group.join('+'));
        });
      }
      const [x, y, cardWidth, cardHeight] = c.card;
      const moved = lib.measureFrozenCard({
        api, lesson, frame, pointFocus: point.focus, pointFrameList: frames, navTick: 1, cameraNavigation: navigation,
        activePoint: point.id, deckMovedRef: { current: null }, deckVisitRef: { current: 1 }, freezeKey: point.id,
        view: { width, height, top, bottom: 80 }, frozen: { x, y, width: cardWidth, height: cardHeight },
      });
      settle();
      const final = camera(), [safeLeft, safeRight, safeTop, safeBottom] = c.safe;
      const subjects = frame.ids.map(id => {
        const box = project([id]);
        const fonts = api.elements.filter(e => !e.isDeleted && e.type === 'text' && e.containerId === id && !e.customData?.dlCodeName);
        assert.ok(fonts.length && fonts.every(e => e.fontSize === 20), id + ' authored 20px label');
        return { id, labelPx: fonts[0].fontSize * final[2], left: box.x, right: box.x + box.width,
          top: box.y, bottom: box.y + box.height };
      });
      console.log('AVOIDANCE_GEOMETRY ' + JSON.stringify({ name: c.name, primary, moved, final, safe: c.safe, subjects }));
      if (c.accepted) {
        assert.equal(moved, true, 'the accepted avoidance must still move');
        near(final, c.accepted, 'accepted camera');
      }
      if (!moved) assert.deepEqual(final, primary, 'an infeasible fit leaves the completed primary alone');
      assert.ok(subjects.every(s => s.labelPx >= 12 && s.left >= safeLeft && s.right <= safeRight &&
        s.top >= safeTop && s.bottom <= safeBottom), c.name + ': frame subjects must fit the readable safe area');
      console.log('PASS avoidance geometry / ' + c.name);
    } catch (error) {
      console.error('FAIL avoidance geometry / ' + c.name + ': ' + error.message);
      failures.push(error);
    } finally {
      stop?.(); settle(); lib.setViewInsets({});
    }
  }
  if (failures.length) throw new AggregateError(failures, 'frozen-card readable geometry');
}
