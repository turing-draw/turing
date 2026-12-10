// content-zh marks author/API diagnostics and unchanged content matching, outside product UI.
import { validateLesson, checkDiagrams, elementDiagrams } from './lesson.mjs';
import { checkSourceFields } from './sourceLinks.mjs';
import { isForbiddenJsonKey } from '../../shared/constants.ts';

export const COURSE_CACHE_FORMAT = 1;
export const MAX_COURSE_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();
const validatedSessions = new WeakSet();
const validatedLessons = new WeakSet();
const lessonRevisions = new WeakMap();
export const isValidatedCourseSession = value => typeof value === 'object' && value !== null && validatedSessions.has(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const courseError = (code, message) => Object.assign(new Error(message), { code });
const fail = (code, message) => { throw courseError(code, message); };
export function courseString(value, field, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail('invalid-course', `${field} must be a nonempty string`);
  }
  return value;
}
export function normalizeCourseScope(scope) {
  if (!object(scope) || Object.keys(scope).some(key => !['ownerId', 'streamId'].includes(key))) {
    fail('invalid-scope', 'Scope must contain only authenticated ownerId and streamId');
  }
  return Object.freeze({ ownerId: courseString(scope.ownerId, 'ownerId'), streamId: courseString(scope.streamId, 'streamId') });
}
export const sameCourseScope = (a, b) => !!a && !!b && a.ownerId === b.ownerId && a.streamId === b.streamId;
export const courseCacheKey = scope => JSON.stringify([normalizeCourseScope(scope).ownerId, scope.streamId]);

// No credentials or arbitrary executable/prototype-bearing objects enter the cache.
// This deliberately checks keys, not prose: a course can legitimately discuss tokens.
function inspect(value, depth = 0) {
  if (depth > 64) fail('invalid-course', 'Course JSON is too deeply nested');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (!object(value) && !Array.isArray(value)) fail('invalid-course', 'Course must contain only JSON values');
  if (object(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('invalid-course', 'Course must contain only plain JSON objects');
  for (const key of Object.keys(value)) {
    if (isForbiddenJsonKey(key)) fail('unsafe-course-field', 'Course contains a forbidden field');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) fail('invalid-course', 'Course accessors are not allowed');
    inspect(descriptor.value, depth + 1);
  }
}
export function cloneCourseJson(input, maxBytes = MAX_COURSE_BYTES) {
  let value = input;
  if (typeof input === 'string') {
    if (encoder.encode(input).byteLength > maxBytes) fail('course-too-large', 'Course exceeds the byte limit');
    try { value = JSON.parse(input); } catch { fail('invalid-json', 'Course must be valid JSON'); }
  }
  inspect(value);
  const wire = JSON.stringify(value);
  if (encoder.encode(wire).byteLength > maxBytes) fail('course-too-large', 'Course exceeds the byte limit');
  return JSON.parse(wire);
}
export function freezeCourse(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freezeCourse); Object.freeze(value); }
  return value;
}
export function canonicalCourse(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalCourse).join(',')}]`;
  if (object(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalCourse(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

const sessionFields = ['sessionId', 'title', 'lesson'];
const lessonFields = ['title', 'layout', 'direction', 'nodes', 'edges', 'groups', 'steps', 'diagrams', 'glossary', 'legend', 'sourceRepo', 'rootDirection'];
function fields(value, allowed, at) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('invalid-course', `${at} contains unsupported fields`);
}
const elementCommon = ['id', 'diagram', 'label', 'step', 'refs', 'code', 'src', 'takeaway'];
const frameFields = ['id', 'title', 'text', 'focus', 'anchor'];
const pointFields = ['id', 'title', 'text', 'more', 'gist', 'focus', 'role', 'diagram', 'demo', 'frames', 'html', 'html_en'];
const stepFields = ['id', 'title', 'narration', 'analysis', 'focus', 'source', 'gist', 'points', 'kind', 'diagram', 'demo', 'frames', 'html', 'html_en'];
function checkCourseFields(lesson) {
  fields(lesson, lessonFields, 'lesson');
  const each = (items, visit) => {
    if (items === undefined) return;
    if (!Array.isArray(items)) fail('invalid-course', 'Course collections must be arrays');
    items.forEach(visit);
  };
  const element = (item, allowed, at) => {
    fields(item, allowed, at);
    each(item.refs, ref => fields(ref, ['code', 'src', 'side'], 'source reference'));
    if (item.parallel !== undefined) fields(item.parallel, ['kind', 'n', 'label'], 'parallel');
  };
  const selection = (item, allowed, at) => {
    fields(item, allowed, at);
    each(item.frames, frame => fields(frame, frameFields, 'frame'));
    each(item.demo, hop => fields(hop, ['edge', 'reverse', 'direction'], 'demo hop'));
  };
  each(lesson.nodes, node => element(node, [...elementCommon, 'module', 'parallel', 'shape', 'color', 'kind', 'role', 'lane', 'at'], 'node'));
  each(lesson.edges, edge => {
    element(edge, [...elementCommon, 'from', 'to', 'seq', 'back', 'style', 'color'], 'edge');
    if (object(edge.seq)) fields(edge.seq, ['n', 'dir', 'label'], 'edge seq');
  });
  each(lesson.groups, group => {
    element(group, ['id', 'diagram', 'module', 'label', 'takeaway', 'parallel', 'children', 'step', 'direction', 'color', 'style', 'band', 'refs'], 'group');
    checkSourceFields('分组', group); // content-zh
  });
  each(lesson.diagrams, diagram => {
    fields(diagram, ['id', 'title', 'short', 'kind', 'direction', 'flows'], 'diagram');
    each(diagram.flows, flow => {
      fields(flow, ['id', 'title', 'hops'], 'diagram flow');
      if (!Array.isArray(flow.hops)) fail('invalid-course', 'Diagram flow hops must be an array');
      each(flow.hops, hop => fields(hop, ['edge', 'step', 'label', 'code', 'reverse'], 'diagram flow hop'));
    });
  });
  each(lesson.steps, step => {
    selection(step, stepFields, 'step');
    each(step.points, point => selection(point, pointFields, 'point'));
  });
  each(lesson.legend, item => fields(item, ['diagram', 'style', 'color', 'label'], 'legend'));
  if (lesson.sourceRepo !== undefined) fields(lesson.sourceRepo, ['owner', 'repo', 'commit'], 'sourceRepo');
  if (lesson.glossary !== undefined) {
    if (!object(lesson.glossary)) fail('invalid-course', 'Glossary must be an object');
    Object.values(lesson.glossary).forEach(entry => fields(entry, ['title', 'md'], 'glossary entry'));
  }
}

// Legacy diagram flows are authored metadata, not step/point playback commands.
// Keep every hop (including repeats), its source explanation and course-step link.
function checkCourseFlows(lesson) {
  const diagrams = elementDiagrams(lesson);
  const edges = new Set(lesson.edges.map(edge => edge.id));
  const steps = new Set(lesson.steps.map(step => step.id));
  for (const diagram of lesson.diagrams || []) {
    const ids = new Set();
    for (const flow of diagram.flows || []) {
      if (typeof flow.id !== 'string' || !flow.id.trim() || ids.has(flow.id)) fail('invalid-course', 'Diagram flow id must be a unique nonempty string');
      ids.add(flow.id);
      if (typeof flow.title !== 'string' || !flow.title.trim()) fail('invalid-course', 'Diagram flow title must be a nonempty string');
      for (const hop of flow.hops) {
        if (!edges.has(hop.edge) || diagrams.get(hop.edge) !== diagram.id) fail('invalid-course', 'Diagram flow hop must reference an edge in its diagram');
        if (!Number.isSafeInteger(hop.step) || !steps.has(hop.step)) fail('invalid-course', 'Diagram flow hop must reference a course step');
        if (typeof hop.label !== 'string' || (hop.code !== undefined && typeof hop.code !== 'string')) fail('invalid-course', 'Diagram flow hop label and optional code must be strings');
        if (hop.reverse !== undefined && typeof hop.reverse !== 'boolean') fail('invalid-course', 'Diagram flow hop reverse must be a boolean');
      }
    }
  }
}

/** The persisted projection is content, not an HTTP response, layout cache or login state. */
export function validateCourseSession(input) {
  if (isValidatedCourseSession(input)) return input;
  const value = cloneCourseJson(input);
  fields(value, sessionFields, 'session');
  const sessionId = courseString(value.sessionId, 'sessionId');
  checkCourseFields(value.lesson);
  // Unlike legacy reads, the new stream must not repair cross-diagram references.
  checkDiagrams(value.lesson);
  const lesson = validateLesson(value.lesson);
  checkCourseFlows(lesson);
  const title = value.title === undefined ? lesson.title : courseString(value.title, 'title', 4096);
  if (title !== lesson.title) fail('invalid-course', 'Session title must match lesson.title');
  const result = { sessionId, title, lesson };
  // Recheck after normalization and cap normalized output as well as input.
  const frozen = freezeCourse(cloneCourseJson(result));
  validatedSessions.add(frozen);
  validatedLessons.add(frozen.lesson);
  return frozen;
}

export function prepareCourseCacheRecord(input, expectedScope) {
  if (object(input) && [Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    const sessionDesc = Object.getOwnPropertyDescriptor(input, 'session');
    if (sessionDesc && 'value' in sessionDesc && isValidatedCourseSession(sessionDesc.value)) {
      fields(input, ['format', 'scope', 'courseRevision', 'session'], 'cache record');
      const formatDesc = Object.getOwnPropertyDescriptor(input, 'format');
      const scopeDesc = Object.getOwnPropertyDescriptor(input, 'scope');
      const revDesc = Object.getOwnPropertyDescriptor(input, 'courseRevision');
      if (!formatDesc || !('value' in formatDesc) || !scopeDesc || !('value' in scopeDesc) || !revDesc || !('value' in revDesc)) {
        fail('invalid-course', 'Course accessors are not allowed');
      }
      if (formatDesc.value !== COURSE_CACHE_FORMAT) fail('cache-format', 'Unsupported course cache format');
      const scope = normalizeCourseScope(cloneCourseJson(scopeDesc.value));
      if (expectedScope && !sameCourseScope(scope, normalizeCourseScope(expectedScope))) fail('scope-mismatch', 'Cached course belongs to another scope');
      const courseRevision = courseString(revDesc.value, 'courseRevision');
      return freezeCourse({ format: COURSE_CACHE_FORMAT, scope, courseRevision, session: sessionDesc.value });
    }
  }
  const value = cloneCourseJson(input);
  fields(value, ['format', 'scope', 'courseRevision', 'session'], 'cache record');
  if (value.format !== COURSE_CACHE_FORMAT) fail('cache-format', 'Unsupported course cache format');
  const scope = normalizeCourseScope(value.scope);
  if (expectedScope && !sameCourseScope(scope, normalizeCourseScope(expectedScope))) fail('scope-mismatch', 'Cached course belongs to another scope');
  const courseRevision = courseString(value.courseRevision, 'courseRevision');
  return freezeCourse({ format: COURSE_CACHE_FORMAT, scope, courseRevision, session: validateCourseSession(value.session) });
}

/** Must match server/teaching-revision.mjs exactly, including JSON property order. */
export async function courseContentRevision(lesson) {
  const isValidated = typeof lesson === 'object' && lesson !== null && validatedLessons.has(lesson);
  if (isValidated && lessonRevisions.has(lesson)) return lessonRevisions.get(lesson);
  const normalized = isValidated ? lesson : validateLesson(lesson);
  const bytes = encoder.encode(JSON.stringify(normalized));
  if (!globalThis.crypto?.subtle) fail('hash-unavailable', 'Content verification requires Web Crypto');
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  if (isValidated) lessonRevisions.set(lesson, digest);
  return digest;
}

export async function verifyCourseCacheRecord(input, expectedScope) {
  const record = prepareCourseCacheRecord(input, expectedScope);
  if (await courseContentRevision(record.session.lesson) !== record.courseRevision) fail('revision-mismatch', 'Course content does not match its revision');
  return record;
}
