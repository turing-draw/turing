import { DurableObject } from 'cloudflare:workers';
import { StreamRelayCore, streamJSON } from './stream-relay-core.mjs';
import { STREAM_GRANT_HEADER } from './stream-protocol.mjs';

// The single storage key. Value: the last accepted, verified full course as JSON (≤ ~1 MiB, SQLite-backed DO).
export const RETAINED_COURSE_KEY = 'retained-course-v1';

// One object per server-assigned owner/stream. Coordination state (epoch, seq, lease) is not persisted.
// ctx.storage holds only the last full course, so a new reader can open it while no publisher is online.
// Losing the instance still produces a new epoch; publishers always resend a full snapshot after hello.
export class CourseStreamRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const storage = ctx.storage;
    this.core = new StreamRelayCore({ store: {
      load: () => storage.get(RETAINED_COURSE_KEY),
      save: value => storage.put(RETAINED_COURSE_KEY, value),
      clear: () => storage.delete(RETAINED_COURSE_KEY),
    } });
    ctx.blockConcurrencyWhile(() => this.core.restore());
  }
  // Only the authenticated Worker router can reach this private binding. It overwrites the grant header.
  // Use fetch, not RPC: native HTTP streaming propagates cancellation back to the SSE source.
  fetch(request) {
    let grant;
    try { grant = JSON.parse(request.headers.get(STREAM_GRANT_HEADER)); }
    catch { return streamJSON({ ok: false, error: 'unauthorized' }, 401); }
    return this.core.handle(request, grant);
  }
}
