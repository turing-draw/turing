import { STREAM_GRANT_HEADER, streamError, streamIdOK } from './stream-protocol.mjs';
import { streamJSON } from './stream-relay-core.mjs';
import { STREAM_GET_ROUTES, STREAM_PUBLISH_ROUTES, STREAM_ROUTE_RE } from '../shared/constants.ts';

const keyOK = value => typeof value === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(value);

function configuredScope(streamId, env) {
  let streams;
  try {
    if (!streamIdOK(env.STREAM_OWNER_ID) || typeof env.STREAM_IDS_JSON !== 'string' || env.STREAM_IDS_JSON.length > 16384) throw new Error();
    streams = JSON.parse(env.STREAM_IDS_JSON);
    if (!Array.isArray(streams) || streams.length > 128 || streams.some(id => !streamIdOK(id)) || new Set(streams).size !== streams.length) throw new Error();
  } catch { throw streamError(503, 'stream-scope-not-configured'); }
  if (!streams.includes(streamId)) throw streamError(404, 'stream-not-found');
  return { ownerId: env.STREAM_OWNER_ID, streamId };
}

async function sameKey(expected, supplied) {
  // Fixed-length digests and no early-exit comparison. Neither input nor digest leaves this function.
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([expected, supplied].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < 32; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

// Only the Worker entrypoint calls this. Public readers cannot choose the owner or acquire write permission.
// STREAM_PUBLISH_KEY is a Worker secret, never a Vite variable or a value in checked-in Wrangler vars.
export function createStreamRelayRouter({ now = Date.now } = {}) {
  return async (request, env) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/streams/')) return null;
    try {
      const match = STREAM_ROUTE_RE.exec(url.pathname);
      if (!match) throw streamError(404, 'not-found');
      if (url.search || url.hash || url.username || url.password) throw streamError(400, 'invalid-stream-url');
      const route = match[2];
      if (request.method !== (STREAM_GET_ROUTES.has(route) ? 'GET' : 'POST')) throw streamError(405, 'method-not-allowed');
      // No CORS: browser traffic is same-origin. Native publishers can omit Origin.
      const origin = request.headers.get('origin');
      if (origin !== null && origin !== url.origin) throw streamError(403, 'cross-origin-forbidden');
      const scope = configuredScope(match[1], env);
      const authorization = request.headers.get('authorization');
      let publish = false;
      if (STREAM_PUBLISH_ROUTES.has(route) || authorization !== null) {
        if (!keyOK(env.STREAM_PUBLISH_KEY)) throw streamError(503, 'stream-publisher-not-configured');
        // Plain HTTP is only for isolated loopback tests; remote publishers must use HTTPS.
        if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw streamError(400, 'https-required');
        const token = /^Bearer ([A-Za-z0-9_-]{32,256})$/i.exec(authorization ?? '')?.[1];
        if (!token || !await sameKey(env.STREAM_PUBLISH_KEY, token)) throw streamError(401, 'unauthorized');
        publish = true;
      }
      if (route === 'context') {
        return streamJSON({ ok: true, schemaVersion: 1, ...scope, permissions: { read: true, publish } });
      }
      if (!env.STREAM_RELAYS?.getByName) throw streamError(503, 'stream-relay-not-configured');
      const grant = { ...scope, actorId: publish ? 'shared-publisher' : 'public-reader', read: true, publish, expiresAt: now() + 300000 };
      // The private binding's fetch transport propagates streaming cancellation. Never forward credentials
      // or trust a client-supplied internal grant: construct a fresh header set and overwrite the grant.
      const headers = new Headers();
      for (const name of ['content-type', 'content-length', 'last-event-id']) {
        const value = request.headers.get(name); if (value !== null) headers.set(name, value);
      }
      headers.set(STREAM_GRANT_HEADER, JSON.stringify(grant));
      return await env.STREAM_RELAYS.getByName(`${scope.ownerId}/${scope.streamId}`).fetch(new Request(request, { headers }));
    } catch (error) {
      if (!error?.code) {
        console.error(JSON.stringify({ event: 'stream-auth-unexpected-error', path: url.pathname, errorName: error?.name ?? 'Error' }));
      }
      return streamJSON({ ok: false, error: error?.code ?? 'relay-unavailable' }, error?.status ?? 503);
    }
  };
}
