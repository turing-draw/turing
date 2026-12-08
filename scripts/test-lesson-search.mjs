import assert from 'node:assert/strict';
import { buildSearchIndex, searchLessonIndex } from '../src/lib/lessonSearch.mjs';

const sampleLesson = {
  title: 'vLLM 请求全链路',
  diagrams: [
    { id: 'module', title: 'vLLM 模块图', kind: 'module' },
    { id: 'exec', title: 'vLLM 混合批次执行', kind: 'detail' },
  ],
  nodes: [
    { id: 'n_sched', diagram: 'module', label: 'Scheduler\n调度核心', code: ['Scheduler.schedule'], shape: 'rectangle', step: 1 },
    { id: 'n_kv', diagram: 'exec', label: 'PagedAttention KV Cache', takeaway: '按块映射物理槽位', shape: 'rectangle', step: 2 },
    { id: 'n_note', diagram: 'module', kind: 'note', label: '辅助注释', shape: 'rectangle', step: 1 },
  ],
  groups: [
    { id: 'g_engine', diagram: 'module', label: 'EngineCore 进程', children: ['n_sched'], step: 1 },
  ],
  edges: [],
  glossary: {
    paged_attention: { title: 'PagedAttention', md: '按固定大小物理块管理 KV 缓存。' },
    slot_mapping: { title: 'slot_mapping', md: '把每个 token 映射到物理槽位号。' },
  },
  steps: [
    {
      id: 1,
      diagram: 'module',
      title: '细节 1 · 请求入站与总览',
      narration: '进入系统并由调度器排程。',
      points: [
        { id: 'ov_1', role: 'overview', title: '在模块图里的位置', text: '概览入口', focus: ['n_sched'] },
        { id: 'p_sched', title: '`Scheduler` 分流策略', text: '优先续跑 Decode，剩余预算分给 Prefill。', focus: ['n_sched'] },
      ],
    },
    {
      id: 2,
      diagram: 'exec',
      title: '2. KV 查表与写入',
      narration: '用 `slot_mapping` 写入物理 KV 槽位。',
      points: [
        { id: 'p_slot', title: '查表写槽与 `c14` 因果读取', text: '逻辑位置经页表换算到物理槽位。', focus: ['n_kv'] },
      ],
    },
  ],
};

const index = buildSearchIndex(sampleLesson, 'zh');

// Overview points and note nodes are excluded.
assert.ok(!index.some(item => item.pointId === 'ov_1'), 'overview 子点不进入检索结果');
assert.ok(!index.some(item => item.nodeId === 'n_note'), 'note 辅助节点不进入检索结果');

// Plain titles strip inline backticks and step numbers.
const step1 = index.find(item => item.id === 'step:1');
const pSched = index.find(item => item.id === 'point:1:p_sched');
assert.equal(step1?.title, '请求入站与总览');
assert.equal(pSched?.title, 'Scheduler 分流策略');

// Empty query returns steps first, then glossary terms.
const defaults = searchLessonIndex(index, '');
assert.deepEqual(defaults.map(item => item.id), ['step:1', 'step:2', 'term:paged_attention', 'term:slot_mapping']);

// Exact match outranks prefix and substring (case-insensitive).
const bySlot = searchLessonIndex(index, 'SLOT_MAPPING');
assert.equal(bySlot[0]?.id, 'term:slot_mapping', '精确匹配术语应排在最前');
assert.ok(bySlot.some(item => item.id === 'step:2'), '正文提到 slot_mapping 的步骤也应被召回');

// Prefix outranks substring.
const bySched = searchLessonIndex(index, 'scheduler');
assert.equal(bySched[0]?.id, 'node:n_sched', '精确标题匹配应排第一');
assert.equal(bySched[1]?.id, 'point:1:p_sched', '前缀匹配应高于正文包含');

// Multi-token search across title and body.
const multi = searchLessonIndex(index, '因果 槽位');
assert.equal(multi[0]?.id, 'point:2:p_slot', '多词组合应命中对应子点');

// Group indexing works cleanly.
const byGroup = searchLessonIndex(index, 'EngineCore');
assert.equal(byGroup[0]?.id, 'group:g_engine');
assert.equal(byGroup[0]?.nodeId, 'g_engine');

// Code name lookup works on nodes.
const byCode = searchLessonIndex(index, 'Scheduler.schedule');
assert.equal(byCode[0]?.id, 'node:n_sched');

// Empty / unknown lesson safely returns empty array.
assert.deepEqual(buildSearchIndex(null), []);
assert.deepEqual(searchLessonIndex(index, '不存在的关键词'), []);

console.log('PASS lessonSearch: 索引构建、排除 overview/note、大小写无关排序（精确>前缀>包含）、多词匹配');
