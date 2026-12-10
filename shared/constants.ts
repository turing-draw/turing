export const STREAM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const LEGACY_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const streamIdOK = (value: unknown): value is string =>
  typeof value === 'string' && STREAM_ID_RE.test(value);

export const legacySessionIdOK = (value: unknown): value is string =>
  typeof value === 'string' && LEGACY_SESSION_ID_RE.test(value);

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Server-assigned grant on the private Worker -> Durable Object binding only. */
export const STREAM_GRANT_HEADER = 'x-turing-internal-stream-grant';
export const STREAM_EVENT = 'turing-stream';
export const STREAM_MAX_BYTES = 1024 * 1024;
export const STREAM_EVENT_MAX_BYTES = STREAM_MAX_BYTES + 8192;
export const ACTION_TTL_MS = 30_000;

export const STREAM_ROUTE_RE =
  /^\/api\/streams\/([A-Za-z0-9_-]{1,128})\/(context|events|publisher-events|publish|snapshot-request|lease)$/;
export const STREAM_PUBLISH_ROUTES = new Set(['publish', 'publisher-events', 'lease']);
export const STREAM_GET_ROUTES = new Set(['context', 'events', 'publisher-events']);

/**
 * Unified JSON key blacklist shared across Worker protocol, local relay, publisher, and browser cache.
 * Inspects JSON keys (never prose values) to reject prototype pollution and credential fields fail-closed.
 */
export const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
export const SECRET_JSON_KEY_RE =
  /^(?:password|passwd|token|authtoken|bearertoken|accesstoken|refreshtoken|apitoken|idtoken|sessiontoken|sessioncookie|accountsecret|clientsecret|secretapikey|apikey|privatekey|authorization|cookies?|setcookie|secret|credentials?)$/i;

export function isForbiddenJsonKey(key: string): boolean {
  if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
  return SECRET_JSON_KEY_RE.test(key.replace(/[-_]/g, ''));
}

/** Protocol-defined error codes allowed to cross untrusted server diagnostic boundaries. */
export const STREAM_PROTOCOL_ERROR_CODES = new Set([
  'unauthorized', 'forbidden', 'scope-mismatch', 'publisher-busy', 'snapshot-required',
  'epoch-mismatch', 'base-revision-mismatch', 'session-mismatch', 'event-id-conflict', 'action-dedupe-full',
  'action-expired-or-too-long', 'rate-limited', 'connection-limit', 'stream-limit', 'relay-unavailable',
  'stream-sequence-exhausted', 'stream-scope-not-configured', 'stream-publisher-not-configured',
  'stream-relay-not-configured', 'stream-not-found', 'not-found', 'cross-origin-forbidden', 'https-required',
  'invalid-stream-url', 'method-not-allowed', 'invalid-local-authority', 'loopback-required', 'local-stream-disabled',
  'invalid-local-owner', 'unexpected-body', 'request-aborted', 'request-timeout', 'payload-too-large',
  'invalid-lesson', 'revision-mismatch', 'invalid-json', 'invalid-lease', 'invalid-fields', 'payload-too-deep',
  'forbidden-field', 'invalid-course-json', 'invalid-envelope', 'invalid-session', 'invalid-patch',
  'session-title-mismatch', 'invalid-action', 'invalid-action-session', 'invalid-action-revision', 'invalid-kind',
  'json-required', 'body-required', 'invalid-utf8',
]);
