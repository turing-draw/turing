import { validateCourseSession, cloneCourseJson } from '../src/lib/course-cache-schema.mjs';
export { courseContentRevision as streamCourseRevision } from '../src/lib/course-cache-schema.mjs';
import { parseTeachingAction } from '../src/lib/teaching-actions.mjs';

// Server-assigned grant on the private Worker → Durable Object binding only.
export const STREAM_GRANT_HEADER = 'x-turing-internal-stream-grant';
export const STREAM_EVENT = 'turing-stream';
export const STREAM_MAX_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
export const streamObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const streamIdOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
export const streamError = (status, code) => Object.assign(new Error(code), { status, code });
const fail = code => { throw streamError(400, code); };
const token = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
const fields = (value, allowed) => {
  if (!streamObject(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('invalid-fields');
};
const forbidden = new Set(['__proto__', 'prototype', 'constructor', 'password', 'token', 'accesstoken', 'refreshtoken',
  'apitoken', 'idtoken', 'sessiontoken', 'sessioncookie', 'credentials', 'accountsecret', 'clientsecret', 'secretapikey',
  'apikey', 'privatekey', 'authorization', 'cookie', 'setcookie']);

// Inspect JSON keys, never natural-language values. Reject rather than silently redact.
export function assertStreamJSON(value, depth = 0) {
  if (depth > 48) fail('payload-too-deep');
  if (value === null || ['string', 'boolean'].includes(typeof value)) return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { for (const item of value) assertStreamJSON(item, depth + 1); return; }
  if (!streamObject(value)) fail('invalid-json');
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.has(key) || forbidden.has(key.replace(/[-_]/g, '').toLowerCase())) fail('forbidden-field');
    assertStreamJSON(item, depth + 1);
  }
}

export function parseStreamPublish(raw) {
  const wire = typeof raw === 'string' ? raw : JSON.stringify(raw);
  if (typeof wire !== 'string' || encoder.encode(wire).length > STREAM_MAX_BYTES) throw streamError(413, 'payload-too-large');
  let value;
  try { value = JSON.parse(wire); } catch { fail('invalid-json'); }
  assertStreamJSON(value);
  // Use the same recursive credential/plain-JSON guard as the browser cache, including patches.
  try { cloneCourseJson(value, STREAM_MAX_BYTES); } catch { fail('invalid-course-json'); }
  const common = ['schemaVersion', 'kind', 'epoch', 'publisherId', 'baseRevision', 'courseRevision'];
  if (!streamObject(value) || value.schemaVersion !== 1 || !streamIdOK(value.epoch) || !streamIdOK(value.publisherId)
    || !(value.baseRevision === null || token(value.baseRevision)) || !token(value.courseRevision)) fail('invalid-envelope');
  if (value.kind === 'snapshot') {
    fields(value, [...common, 'session']);
    fields(value.session, ['sessionId', 'title', 'lesson']);
    if (!streamIdOK(value.session.sessionId) || !streamObject(value.session.lesson)
      || (value.session.title !== undefined && (typeof value.session.title !== 'string' || value.session.title.length > 4096))) fail('invalid-session');
    // The relay and cache must agree on course fields, diagram references, normalization and title.
    try { value.session = validateCourseSession(value.session); } catch { fail('invalid-session'); }
  } else if (value.kind === 'patch') {
    fields(value, [...common, 'sessionId', 'patch']);
    fields(value.patch, ['title', 'lesson']);
    if (!streamIdOK(value.sessionId) || value.baseRevision === null
      || encoder.encode(wire).length > 256 * 1024
      || (value.patch.title !== undefined && value.patch.title !== null && (typeof value.patch.title !== 'string' || value.patch.title.length > 4096))
      || (value.patch.lesson !== undefined && !streamObject(value.patch.lesson))) fail('invalid-patch');
    if (value.patch.title !== undefined && value.patch.title !== null && value.patch.title !== value.patch.lesson?.title) fail('session-title-mismatch');
  } else if (value.kind === 'action') {
    fields(value, [...common, 'expiresAt', 'action']);
    if (!Number.isSafeInteger(value.expiresAt) || value.baseRevision !== value.courseRevision) fail('invalid-action');
    try { value.action = parseTeachingAction(value.action); } catch { fail('invalid-action'); }
    if (!streamIdOK(value.action.sessionId)) fail('invalid-action-session');
    if (value.action.courseRevision !== value.courseRevision) fail('invalid-action-revision');
  } else fail('invalid-kind');
  return value;
}

export function encodeStreamEvent(event) {
  const id = ['snapshot', 'patch', 'action'].includes(event.kind) ? `id: ${event.epoch}:${event.seq}\n` : '';
  return encoder.encode(`${id}event: ${STREAM_EVENT}\ndata: ${JSON.stringify(event)}\n\n`);
}

export async function readStreamBody(request, maxBytes = STREAM_MAX_BYTES) {
  const declared = request.headers.get('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) throw streamError(413, 'payload-too-large');
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) throw streamError(415, 'json-required');
  const reader = request.body?.getReader();
  if (!reader) throw streamError(400, 'body-required');
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); throw streamError(413, 'payload-too-large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const joined = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(joined); }
  catch { throw streamError(400, 'invalid-utf8'); }
}
