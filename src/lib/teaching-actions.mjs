// content-zh marks author/API diagnostics and unchanged content matching, outside product UI.
// Transient, manual teaching beats. This is not snapshot invalidation or a replay log.
export const TEACHING_ACTION_EVENT = 'teaching-action';
const DEFAULTS = { maxEventBytes: 64 * 1024, maxFramesPerEvent: 12, maxQueuedFrames: 48,
  maxQueuedBytes: 256 * 1024, maxSeenEvents: 256 };
const encoder = new TextEncoder();
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function keys(value, allowed, at) {
  if (!object(value) || Object.keys(value).some(key => !allowed.includes(key))) fail('invalid-payload', `${at} has invalid fields`);
}
function string(value, at, limit = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    fail('invalid-payload', `${at} must be a nonempty string (at most ${limit} characters)`);
  }
  return value;
}
const sameScope = (a, b) => a === b || !!a && !!b && a.sessionId === b.sessionId
  && a.courseRevision === b.courseRevision && a.diagramId === b.diagramId;
function readScope(value) {
  if (!value) return null;
  return { sessionId: string(value.sessionId, 'sessionId'), courseRevision: string(value.courseRevision, 'courseRevision'),
    diagramId: string(value.diagramId, 'diagramId', 32) };
}
function parse(raw, limits) {
  let wire;
  try { wire = typeof raw === 'string' ? raw : JSON.stringify(raw); }
  catch { fail('invalid-payload', 'Payload must be JSON'); }
  if (typeof wire !== 'string') fail('invalid-payload', 'Payload must be JSON');
  if (wire.length > limits.maxEventBytes) fail('event-too-large', 'Teaching action exceeds the byte limit');
  const bytes = encoder.encode(wire).byteLength;
  if (bytes > limits.maxEventBytes) fail('event-too-large', 'Teaching action exceeds the byte limit');
  let value;
  try { value = JSON.parse(wire); }
  catch { fail('invalid-payload', 'Payload must be valid JSON'); }
  keys(value, ['schemaVersion', 'eventId', 'sessionId', 'courseRevision', 'diagramId', 'frames'], 'event');
  if (value.schemaVersion !== 1) fail('invalid-payload', 'schemaVersion must be 1');
  const scope = readScope(value);
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(scope.diagramId)) fail('invalid-payload', 'diagramId is invalid');
  const eventId = string(value.eventId, 'eventId', 160);
  if (!Array.isArray(value.frames) || value.frames.length < 1 || value.frames.length > limits.maxFramesPerEvent) {
    fail('invalid-payload', `frames must contain 1–${limits.maxFramesPerEvent} frames`);
  }
  const ids = new Set();
  const frames = value.frames.map((frame, index) => {
    const at = `frames[${index}]`;
    keys(frame, ['id', 'title', 'text', 'focus', 'anchor', 'demo'], at);
    if (typeof frame.id !== 'string' || !/^[\w-]{1,40}$/.test(frame.id) || ids.has(frame.id)) fail('invalid-payload', `${at}.id must be valid and unique`);
    ids.add(frame.id);
    for (const key of ['title', 'text']) if (typeof frame[key] !== 'string' || !frame[key].trim()) fail('invalid-payload', `${at}.${key} is required`);
    if (!Array.isArray(frame.focus) || !frame.focus.length || frame.focus.length > 64) fail('invalid-payload', `${at}.focus must contain 1–64 IDs`);
    const focus = Object.freeze(frame.focus.map(id => string(id, `${at}.focus`, 160)));
    if (frame.anchor !== undefined && (typeof frame.anchor !== 'string' || !focus.includes(frame.anchor))) fail('invalid-payload', `${at}.anchor must be in focus`);
    if (!Array.isArray(frame.demo) || frame.demo.length > 64) fail('invalid-payload', `${at}.demo must be an array of at most 64 hops (empty means no arrows)`);
    const demo = Object.freeze(frame.demo.map((hop, i) => {
      keys(hop, ['edge', 'reverse', 'direction'], `${at}.demo[${i}]`);
      const edge = string(hop.edge, `${at}.demo[${i}].edge`, 160);
      if (hop.reverse !== undefined && typeof hop.reverse !== 'boolean') fail('invalid-payload', `${at}.demo[${i}].reverse must be boolean`);
      if (hop.direction !== undefined && !['outbound', 'return', 'both', 'unknown'].includes(hop.direction)) fail('invalid-payload', `${at}.demo[${i}].direction is invalid`);
      return Object.freeze({ edge, ...(hop.reverse !== undefined ? { reverse: hop.reverse } : {}), ...(hop.direction !== undefined ? { direction: hop.direction } : {}) });
    }));
    return Object.freeze({ id: frame.id, title: frame.title, text: frame.text, focus,
      ...(frame.anchor !== undefined ? { anchor: frame.anchor } : {}), demo });
  });
  const event = Object.freeze({ schemaVersion: 1, eventId, ...scope, frames: Object.freeze(frames) });
  return { event, bytes, fingerprint: JSON.stringify(event) };
}

/** Validate a wire payload without admitting it to any queue. References still need the applied lesson. */
export function parseTeachingAction(raw) { return parse(raw, DEFAULTS).event; }

/** Pass the already applied, selected diagramLesson, not an unfiltered multi-diagram lesson. */
export function validateTeachingFrame(frame, lesson) {
  if (!lesson || !Array.isArray(lesson.nodes) || !Array.isArray(lesson.edges) || (lesson.diagrams?.length ?? 0) > 1) {
    fail('invalid-frame', 'An applied single-diagram lesson is required');
  }
  const nodes = new Set(lesson.nodes.filter(node => {
    if (node.kind !== 'note') return true;
    if (node.role) return node.role === 'note';
    const first = node.label.split(/\r\n|\n|\r/, 1)[0];
    return first !== '图例' && !first.endsWith('范围'); // content-zh
  }).map(node => node.id));
  const edges = new Set(lesson.edges.filter(edge => nodes.has(edge.from) && nodes.has(edge.to)).map(edge => edge.id));
  const visible = new Set([...nodes, ...edges]);
  for (let pass = 0; pass < 5; pass++) for (const group of lesson.groups ?? []) {
    if (group.children.some(id => visible.has(id))) visible.add(group.id);
  }
  if (frame.focus.some(id => !visible.has(id))) fail('invalid-frame', 'focus must reference visible elements in the applied diagram');
  if (frame.anchor !== undefined && (!nodes.has(frame.anchor) || !frame.focus.includes(frame.anchor))) fail('invalid-frame', 'anchor must reference a visible focused node');
  if (frame.demo.some(hop => !edges.has(hop.edge))) fail('invalid-frame', 'demo must reference visible edges in the applied diagram');
}

export function createTeachingActionQueue({ getScope, validateFrame, playFrame, onChange = () => {}, now = Date.now, ...options }) {
  if (![getScope, validateFrame, playFrame, onChange, now].every(fn => typeof fn === 'function')) throw new TypeError('Queue callbacks must be functions');
  const limits = { ...DEFAULTS, ...options };
  for (const [key, value] of Object.entries(limits)) {
    if (!Object.hasOwn(DEFAULTS, key) || !Number.isSafeInteger(value) || value < 1) throw new TypeError(`Invalid limit: ${key}`);
  }
  let scope = null, queue = [], queuedBytes = 0, pendingFrames = 0, generation = 0;
  let status = 'idle', reason = null, current = null, active = null, stopped = false;
  const seen = new Map();
  const snapshot = () => Object.freeze({ status, pendingFrames, busy: !!active, current, reason });
  // An observer is not part of playback ownership and cannot block cleanup.
  const notify = () => { try { onChange(snapshot()); } catch { /* observer errors cannot strand playback */ } };
  const clear = (why, nextStatus = 'cancelled') => {
    const previous = active;
    generation++; active = null; queue = []; pendingFrames = 0; queuedBytes = 0;
    current = null; reason = why; status = nextStatus;
    previous?.controller.abort(why);
  };
  const syncScope = () => {
    if (stopped) return;
    const next = readScope(getScope());
    if (sameScope(scope, next)) return;
    const hadScope = scope !== null;
    scope = next; seen.clear();
    if (hadScope || queue.length || active) { clear('scope-changed'); notify(); }
  };
  const validate = (frame, expected) => {
    const result = validateFrame(frame, Object.freeze({ ...expected }));
    if (result && typeof result.then === 'function') {
      // A misconfigured async validator must not create an unhandled rejection.
      Promise.resolve(result).catch(() => {});
      fail('invalid-frame', 'validateFrame must validate synchronously');
    }
    if (result === false) fail('invalid-frame', 'validateFrame rejected the frame');
  };
  const rejected = (code, message) => ({ status: 'rejected', code, message });
  const receive = (raw, { expiresAt } = {}) => {
    if (stopped) return rejected('stopped', 'Teaching action queue has stopped');
    syncScope();
    try {
      const { event, bytes, fingerprint } = parse(raw, limits);
      if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= now() || expiresAt > now() + 30000)) {
        return rejected('action-expired', 'Teaching action deadline is invalid or has passed');
      }
      if (!scope) return rejected('missing-scope', 'No applied lesson scope');
      if (!sameScope(scope, event)) return rejected('scope-mismatch', 'Teaching action must match the applied session, revision and diagram');
      if (seen.has(event.eventId)) return seen.get(event.eventId) === fingerprint
        ? { status: 'duplicate' } : rejected('event-id-conflict', 'eventId was already used with different content');
      if (seen.size >= limits.maxSeenEvents) return rejected('dedupe-full', 'Event identity capacity reached for this scope');
      if (pendingFrames + event.frames.length > limits.maxQueuedFrames || queuedBytes + bytes > limits.maxQueuedBytes) {
        return rejected('queue-full', 'Teaching action queue capacity exceeded');
      }
      for (const frame of event.frames) validate(frame, scope);
      // Validation may call application code; do not accept a batch against a replaced scope.
      syncScope();
      if (stopped || !sameScope(scope, event)) return rejected('scope-mismatch', 'Applied scope changed during validation');
      seen.set(event.eventId, fingerprint);
      queue.push({ event, bytes, index: 0, expiresAt }); queuedBytes += bytes; pendingFrames += event.frames.length;
      if (!active) status = 'ready';
      reason = null; notify();
      return { status: 'accepted' };
    } catch (error) { return rejected(error.code ?? 'invalid-frame', error.message ?? 'Frame validation failed'); }
  };
  const next = async () => {
    syncScope();
    if (stopped || active || !queue.length) return { status: 'ignored' };
    // Deadlines apply to an event, including its unplayed frames. Keep the IDs
    // in seen so a duplicate cannot extend a deadline.
    const expired = entry => entry.expiresAt !== undefined && entry.expiresAt <= now();
    let entry, frame;
    while (queue.length) {
      entry = queue[0];
      frame = entry.event.frames[entry.index];
      if (!expired(entry)) {
        try { validate(frame, scope); }
        catch (error) { clear('invalid-frame'); notify(); return { status: 'failed', code: 'invalid-frame', message: error.message }; }
        syncScope();
        if (stopped || queue[0] !== entry) return { status: 'cancelled' };
        if (!expired(entry)) break;
      }
      queue.shift();
      pendingFrames -= entry.event.frames.length - entry.index;
      queuedBytes -= entry.bytes;
    }
    if (!queue.length) { clear('expired'); notify(); return { status: 'cancelled' }; }
    const job = { generation, controller: new AbortController() };
    active = job; status = 'playing'; reason = null;
    current = Object.freeze({ eventId: entry.event.eventId, frameIndex: entry.index, frameCount: entry.event.frames.length, frame });
    notify();
    if (active !== job) return { status: 'cancelled' };
    const signal = job.controller.signal;
    let abortListener;
    const aborted = new Promise(resolve => { abortListener = () => resolve({ status: 'cancelled' }); signal.addEventListener('abort', abortListener, { once: true }); });
    let playback;
    try { playback = Promise.resolve(playFrame(frame, { signal })).then(() => ({ status: 'played' }), error => ({ status: 'failed', error })); }
    catch (error) { playback = Promise.resolve({ status: 'failed', error }); }
    const outcome = await Promise.race([playback, aborted]);
    signal.removeEventListener('abort', abortListener);
    syncScope();
    if (stopped || active !== job || job.generation !== generation) return { status: 'cancelled' };
    if (outcome.status === 'failed') {
      clear('playback-failed'); notify();
      return { status: 'failed', code: 'playback-failed', message: outcome.error?.message ?? 'Playback failed' };
    }
    active = null; entry.index++; pendingFrames--;
    if (entry.index === entry.event.frames.length) { queue.shift(); queuedBytes -= entry.bytes; }
    status = queue.length ? 'ready' : 'done'; notify();
    return { status: queue.length ? 'played' : 'done' };
  };
  return {
    receive, next,
    cancel(why = 'cancelled') { if (!stopped) { clear(why); notify(); } },
    stop() { if (!stopped) { stopped = true; clear('stopped', 'stopped'); seen.clear(); scope = null; notify(); } },
    getState() { syncScope(); return snapshot(); },
  };
}
