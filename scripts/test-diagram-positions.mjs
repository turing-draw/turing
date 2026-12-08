// 每张图记住最后看过的讲解位置：记录、回读、存储隔离和失效回退。
import assert from 'node:assert/strict';
import { DIAGRAM_POSITIONS_PREFIX, readDiagramPositions, writeDiagramPositions, recordDiagramPosition, diagramEntryPosition } from '../src/lib/diagram-positions.mjs';

const lesson = {
  title: 't', nodes: [{ id: 'a', label: 'A', diagram: 'module' }, { id: 'b', label: 'B', diagram: 'flow' }], edges: [], groups: [],
  diagrams: [{ id: 'module', title: '模块' }, { id: 'flow', title: '链路' }],
  steps: [
    { id: 1, title: '一', diagram: 'module', points: [{ id: 'p1', title: '1.1' }, { id: 'pf', title: '去链路', diagram: 'flow' }] },
    { id: 2, title: '二', diagram: 'module', points: [{ id: 'p2', title: '2.1' }] },
    { id: 3, title: '三', diagram: 'flow', points: [{ id: 'p3', title: '3.1' }, { id: 'p4', title: '3.2' }] },
    { id: 4, title: '四', diagram: 'flow' },
  ],
};
const store = () => { const data = new Map(); return { data, getItem: k => data.has(k) ? data.get(k) : null, setItem: (k, v) => data.set(k, String(v)) }; };

const map = new Map();
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'flow'), { step: 3, point: null, remembered: false }, '首次进入回到该图第一步');
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'module'), { step: 1, point: null, remembered: false });
assert.equal(diagramEntryPosition(map, lesson, undefined, 'none'), null, '没有讲解的图不跳讲解');
const pointsOnly = { ...lesson, steps: structuredClone(lesson.steps.slice(0, 2)) };
pointsOnly.steps[0].points.unshift({ id: 'overview', role: 'overview', diagram: 'flow' });
pointsOnly.steps[1].points.push({ id: 'later', focus: ['b'] });
assert.deepEqual(diagramEntryPosition(map, pointsOnly, undefined, 'flow'), { step: 1, point: 'pf', remembered: false },
  '只有跨图普通子点时，首次进入按讲解顺序跳过概览点');
pointsOnly.steps[0].points.pop();
assert.deepEqual(diagramEntryPosition(map, pointsOnly, undefined, 'flow'), { step: 2, point: 'later', remembered: false },
  '子点可由 focus 推断所在图');

assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 2, point: 'p2', diagram: 'module' }), true);
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 2, point: 'p2', diagram: 'module' }), false, '相同位置不重复写');
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 3, point: 'p4', diagram: 'module' }), false, '讲解不在当前图上时不记');
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 3, point: 'p4', diagram: 'flow' }), true);
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 9, point: null, diagram: 'flow' }), false, '不存在的步不记');
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 1, point: 'nope', diagram: 'module' }), false, '不存在的子点不记');
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'module'), { step: 2, point: 'p2', remembered: true }, '回到模块图上次的步和子点');
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'flow'), { step: 3, point: 'p4', remembered: true }, '回到链路图上次的步和子点');
// 子点自己指向别的图时，位置记在子点所在的图上。
assert.equal(recordDiagramPosition(map, lesson, undefined, { step: 1, point: 'pf', diagram: 'flow' }), true);
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'flow'), { step: 1, point: 'pf', remembered: true });
assert.deepEqual(diagramEntryPosition(map, lesson, undefined, 'module'), { step: 2, point: 'p2', remembered: true }, '另一张图的记忆不受影响');

// 存储按课程隔离，往返一致；损坏或失效的记忆回退到第一步。
const storage = store();
writeDiagramPositions(storage, 'course-a', map);
assert.ok(storage.data.has(DIAGRAM_POSITIONS_PREFIX + 'course-a'));
assert.deepEqual([...readDiagramPositions(storage, 'course-a')], [...map]);
assert.equal(readDiagramPositions(storage, 'course-b').size, 0, '别的课程没有记忆');
storage.setItem(DIAGRAM_POSITIONS_PREFIX + 'bad', '{oops');
assert.equal(readDiagramPositions(storage, 'bad').size, 0, '损坏的存储当作没有记忆');
storage.setItem(DIAGRAM_POSITIONS_PREFIX + 'mixed', JSON.stringify({ module: { step: 'x' }, flow: { step: 4, point: null } }));
assert.deepEqual([...readDiagramPositions(storage, 'mixed')], [['flow', { step: 4, point: null }]], '非法条目被丢弃');
const stale = new Map([['flow', { step: 2, point: 'p2' }], ['module', { step: 1, point: 'gone' }]]);
assert.deepEqual(diagramEntryPosition(stale, lesson, undefined, 'flow'), { step: 3, point: null, remembered: false }, '记忆的步已不在该图上时回到第一步');
assert.deepEqual(diagramEntryPosition(stale, lesson, undefined, 'module'), { step: 1, point: null, remembered: false }, '记忆的子点被删时回到第一步');
assert.equal(readDiagramPositions(null, 'x').size, 0, '没有存储时不报错');
writeDiagramPositions({ setItem() { throw new Error('quota'); } }, 'x', map);

console.log('通过：每图位置记忆的记录、回读、按课程隔离和失效回退');
