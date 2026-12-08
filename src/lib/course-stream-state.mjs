import { createCourseCache } from './course-cache.mjs';
import { COURSE_CACHE_FORMAT, canonicalCourse, cloneCourseJson, courseError, courseString,
  normalizeCourseScope, sameCourseScope, verifyCourseCacheRecord } from './course-cache-schema.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const stale = () => ({ status: 'stale' });
const report = (status, code) => ({ status, code });
const safeCurrent = fn => { try { return !fn || fn() === true; } catch { return false; } };

/** RFC 7396, with identity outside the patch. Arrays are replaced, never appended. */
export function mergeCourseSessionPatch(session, rawPatch) {
  const patch = cloneCourseJson(rawPatch);
  if (!object(patch) || Object.keys(patch).some(key => !['title', 'lesson'].includes(key))) {
    throw courseError('invalid-patch', 'Patch may contain only title and lesson');
  }
  function merge(target, update) {
    if (!object(update)) return update;
    const result = object(target) ? { ...target } : {};
    for (const [key, value] of Object.entries(update)) {
      if (value === null) delete result[key];
      else result[key] = merge(result[key], value);
    }
    return result;
  }
  const merged = merge(cloneCourseJson(session), patch);
  // session.title is a projection of lesson.title, never an independent version.
  if (!Object.hasOwn(patch, 'title')) delete merged.title;
  return cloneCourseJson(merged);
}

/**
 * Content state only. The transport owns authenticated context, epoch/seq and TTL.
 * Mutations are serialized, and observer failures never own commit/cleanup behavior.
 */
export function createCourseStreamState({ scope = null, cache = createCourseCache(), onChange } = {}) {
  let selected = scope === null ? null : normalizeCourseScope(scope);
  let applied = null, needsSnapshot = true, reason = 'initial', cacheStatus = cache ? 'empty' : 'disabled';
  let lastError = null, scopeGeneration = 0, networkGeneration = 0, stopped = false, tail = Promise.resolve();
  const getState = () => Object.freeze({ scope: selected, applied, needsSnapshot, reason, cacheStatus, lastError, stopped });
  const notify = () => { try { onChange?.(getState()); } catch { /* observer only */ } };
  const scoped = generation => !stopped && selected !== null && generation === scopeGeneration;
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }
  function requireSnapshot(code = 'resync-required') {
    if (stopped) return;
    networkGeneration++; needsSnapshot = true; reason = code; notify();
  }
  function reject(code, resync = true) {
    lastError = code;
    if (resync) { needsSnapshot = true; reason = code; networkGeneration++; }
    notify(); return report('rejected', code);
  }
  function context(options) {
    const owner = scopeGeneration, network = networkGeneration;
    return { current: () => scoped(owner) && network === networkGeneration && safeCurrent(options?.isCurrent) };
  }
  async function commit(record, current, isDelta) {
    if (!current()) return stale();
    if (applied && record.courseRevision === applied.courseRevision && record.session.sessionId === applied.session.sessionId) {
      if (canonicalCourse(record.session) !== canonicalCourse(applied.session)) return reject('revision-conflict');
      // A fresh full snapshot may merely reauthorize the retained course after hello.
      needsSnapshot = false; reason = null; lastError = null; notify();
      return { status: 'unchanged', record: applied };
    }
    let saved;
    try { saved = cache ? await cache.save(record, isDelta ? { expectedRevision: applied?.courseRevision ?? null } : {}) : { status: 'disabled' }; }
    catch { saved = report('error', 'cache-io'); }
    if (!current()) return stale();
    if (saved.status !== 'saved' && saved.status !== 'disabled') {
      cacheStatus = 'error'; return reject(saved.code || 'cache-io');
    }
    applied = record; cacheStatus = cache ? 'saved' : 'disabled';
    needsSnapshot = false; reason = null; lastError = null; notify();
    return { status: 'applied', record: applied };
  }
  function receive(raw, options, delta) {
    const { current } = context(options);
    // Clone at receipt, not after awaiting earlier work. Producer mutation is irrelevant.
    let value, parseError;
    try { value = cloneCourseJson(raw); } catch (error) { parseError = error.code || 'invalid-course'; }
    return enqueue(async () => {
      if (!current()) return stale();
      if (parseError) return reject(parseError);
      try {
        if (!object(value)) throw courseError('invalid-course', 'Course update must be an object');
        const expectedFields = delta ? ['scope', 'baseRevision', 'courseRevision', 'sessionId', 'patch'] : ['scope', 'courseRevision', 'session'];
        if (Object.keys(value).some(key => !expectedFields.includes(key))) throw courseError('invalid-course', 'Course update contains unsupported fields');
        const incomingScope = normalizeCourseScope(value.scope);
        if (!sameCourseScope(selected, incomingScope)) return report('rejected', 'scope-mismatch');
        const revision = courseString(value.courseRevision, 'courseRevision');
        let session;
        if (delta) {
          if (needsSnapshot || !applied) return reject('snapshot-required');
          if (value.baseRevision !== applied.courseRevision) return reject('base-revision-mismatch');
          if (value.sessionId !== applied.session.sessionId) return reject('session-mismatch');
          session = mergeCourseSessionPatch(applied.session, value.patch);
        } else session = value.session;
        const record = await verifyCourseCacheRecord({ format: COURSE_CACHE_FORMAT, scope: incomingScope, courseRevision: revision, session });
        if (!current()) return stale();
        return await commit(record, current, delta);
      } catch (error) {
        if (!current()) return stale();
        return reject(error.code || 'invalid-course');
      }
    });
  }
  return {
    getState,
    setScope(scope) {
      if (stopped) return;
      const next = scope === null ? null : normalizeCourseScope(scope);
      if (sameCourseScope(next, selected) || next === selected) return;
      scopeGeneration++; networkGeneration++; selected = next; applied = null;
      needsSnapshot = true; reason = 'scope-changed'; lastError = null; cacheStatus = cache ? 'empty' : 'disabled'; notify();
    },
    requireSnapshot,
    restore() {
      const generation = scopeGeneration, target = selected;
      return enqueue(async () => {
        if (!scoped(generation)) return stale();
        if (applied) return { status: 'unchanged', record: applied };
        if (!cache) return { status: 'disabled' };
        let loaded;
        try { loaded = await cache.load(target); } catch { loaded = report('error', 'cache-io'); }
        if (!scoped(generation)) return stale();
        if (loaded.status === 'hit') {
          try {
            const record = await verifyCourseCacheRecord(loaded.record, target);
            if (!scoped(generation) || applied) return stale();
            applied = record; cacheStatus = 'restored'; lastError = null; notify();
            // Restoring content never replays actions or authorizes incremental updates.
            return { status: 'restored', record };
          } catch (error) { loaded = report('corrupt', error.code || 'invalid-course'); }
        }
        if (!scoped(generation)) return stale();
        cacheStatus = loaded.status === 'miss' ? 'empty' : loaded.status;
        lastError = loaded.code || null; notify(); return loaded;
      });
    },
    applySnapshot: (value, options) => receive(value, options, false),
    applyDelta: (value, options) => receive(value, options, true),
    // Additional diagram/focus checks and live TTL belong to the existing action queue.
    acceptActionScope(value) {
      if (stopped || !applied || needsSnapshot) return report('rejected', 'snapshot-required');
      if (!sameCourseScope(selected, value?.scope) || value?.sessionId !== applied.session.sessionId || value?.courseRevision !== applied.courseRevision) {
        return report('rejected', 'scope-mismatch');
      }
      return { status: 'accepted' };
    },
    stop() {
      if (stopped) return;
      stopped = true; scopeGeneration++; networkGeneration++; selected = null; applied = null;
      needsSnapshot = true; reason = 'stopped'; cache?.close?.(); notify();
    },
  };
}
