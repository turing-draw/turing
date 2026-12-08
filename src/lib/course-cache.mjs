import { courseCacheKey, normalizeCourseScope, prepareCourseCacheRecord, verifyCourseCacheRecord, courseError } from './course-cache-schema.mjs';

export const COURSE_CACHE_DATABASE = 'turing-course-cache';
export const COURSE_CACHE_STORE = 'courses';
const storageError = error => courseError(error?.name === 'QuotaExceededError' ? 'cache-quota' :
  error?.name === 'SecurityError' ? 'cache-unavailable' : 'cache-io', 'Course cache operation failed');
const errorResult = error => ({ status: 'error', code: typeof error?.code === 'string' ? error.code : 'cache-io' });

/** One atomic record per authenticated owner + stream. Never writes actions or auth. */
export function createCourseCache({ indexedDB = globalThis.indexedDB, databaseName = COURSE_CACHE_DATABASE, openTimeoutMs = 3000 } = {}) {
  if (!Number.isSafeInteger(openTimeoutMs) || openTimeoutMs <= 0) throw new TypeError('openTimeoutMs must be positive');
  let opening = null, database = null, closed = false;
  function open() {
    if (closed) return Promise.reject(courseError('cache-closed', 'Course cache is closed'));
    if (database) return Promise.resolve(database);
    if (opening) return opening;
    if (!indexedDB) return Promise.reject(courseError('cache-unavailable', 'IndexedDB is unavailable'));
    opening = new Promise((resolve, reject) => {
      let settled = false, request;
      const finish = (error, db) => {
        if (settled) { db?.close(); return; }
        settled = true; clearTimeout(timer);
        if (error) reject(error); else { database = db; resolve(db); }
      };
      const timer = setTimeout(() => finish(courseError('cache-timeout', 'Opening the course cache timed out')), openTimeoutMs);
      try { request = indexedDB.open(databaseName, 1); }
      catch (error) { finish(storageError(error)); return; }
      request.onupgradeneeded = () => {
        if (settled || closed) { request.transaction.abort(); return; }
        if (!request.result.objectStoreNames.contains(COURSE_CACHE_STORE)) request.result.createObjectStore(COURSE_CACHE_STORE);
      };
      request.onblocked = () => finish(courseError('cache-blocked', 'Another page blocks the course cache upgrade'));
      request.onerror = () => finish(storageError(request.error));
      request.onsuccess = () => {
        const db = request.result;
        if (closed) { db.close(); finish(courseError('cache-closed', 'Course cache is closed')); return; }
        db.onversionchange = () => { db.close(); if (database === db) database = null; };
        finish(null, db);
      };
    }).finally(() => { opening = null; });
    return opening;
  }
  async function transaction(mode, operation) {
    const db = await open();
    if (closed) throw courseError('cache-closed', 'Course cache is closed');
    return new Promise((resolve, reject) => {
      let tx, result, failed;
      try {
        tx = db.transaction(COURSE_CACHE_STORE, mode);
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failed || storageError(tx.error));
        tx.onerror = () => { failed ||= storageError(tx.error); };
        operation(tx.objectStore(COURSE_CACHE_STORE), value => { result = value; }, error => { failed = error; tx.abort(); });
      } catch (error) {
        failed = typeof error?.code === 'string' ? error : storageError(error);
        if (tx) { try { tx.abort(); } catch { reject(failed); } } else reject(failed);
      }
    });
  }
  return {
    async load(scope) {
      try {
        const expected = normalizeCourseScope(scope), key = courseCacheKey(expected);
        const value = await transaction('readonly', (store, done) => { const request = store.get(key); request.onsuccess = () => done(request.result); });
        if (value === undefined) return { status: 'miss' };
        try { return { status: 'hit', record: await verifyCourseCacheRecord(value, expected) }; }
        catch (error) { return { status: 'corrupt', code: error.code || 'invalid-course' }; }
      } catch (error) { return errorResult(error); }
    },
    async save(input, { expectedRevision } = {}) {
      try {
        const record = await verifyCourseCacheRecord(input), key = courseCacheKey(record.scope);
        await transaction('readwrite', (store, done, abort) => {
          const write = () => {
            try { const request = store.put(record, key); request.onsuccess = () => done(undefined); }
            catch (error) { abort(storageError(error)); }
          };
          if (expectedRevision === undefined) { write(); return; }
          // Compare-and-swap in the same transaction also protects against another tab.
          const request = store.get(key);
          request.onsuccess = () => {
            let previous;
            try { previous = request.result === undefined ? null : prepareCourseCacheRecord(request.result, record.scope); }
            catch { abort(courseError('cache-corrupt', 'Stored course failed validation')); return; }
            if ((previous?.courseRevision ?? null) !== expectedRevision) { abort(courseError('cache-conflict', 'Cached revision changed in another page')); return; }
            write();
          };
        });
        return { status: 'saved' };
      } catch (error) { return errorResult(error); }
    },
    close() { closed = true; database?.close(); database = null; },
  };
}
