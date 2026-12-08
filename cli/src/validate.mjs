import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import {
  checkDiagrams,
  checkNodeLinks,
  checkTermLinks,
  lessonDiagrams,
  validateLesson,
} from '../../src/lib/lesson.mjs';
import { validateCourseSession } from '../../src/lib/course-cache-schema.mjs';
import {
  STREAM_MAX_BYTES,
  parseStreamPublish,
  streamCourseRevision,
  streamIdOK,
} from '../../worker/stream-protocol.mjs';
import { lintLessonQuality } from './lint.mjs';

export class CliInputError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CliInputError';
    this.code = code;
  }
}

export function slugifyStreamId(raw) {
  const source = String(raw ?? '').trim();
  const cleaned = source
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (cleaned && streamIdOK(cleaned)) return cleaned;
  if (source) {
    // Non-ASCII filenames (e.g. Chinese) get a deterministic slug instead of colliding on "default".
    return `lesson-${createHash('sha256').update(source).digest('hex').slice(0, 8)}`;
  }
  return 'default';
}

export function deriveStreamId(filePath, parsed, explicitId) {
  if (explicitId !== undefined && explicitId !== null && explicitId !== '') {
    if (!streamIdOK(explicitId)) {
      throw new CliInputError(
        'invalid-stream-id',
        `Invalid --id "${explicitId}". Must match ^[A-Za-z0-9_-]{1,128}$.`,
      );
    }
    return explicitId;
  }
  if (typeof parsed?.sessionId === 'string' && streamIdOK(parsed.sessionId)) {
    return parsed.sessionId;
  }
  const stem = basename(filePath, extname(filePath));
  return slugifyStreamId(stem);
}

async function readBoundedJson(filePath) {
  const resolved = resolve(filePath);
  let fd;
  try {
    fd = await open(resolved, 'r');
  } catch (cause) {
    if (cause?.code === 'ENOENT') throw new CliInputError('file-not-found', `File not found: ${resolved}`);
    throw new CliInputError('file-unreadable', `Cannot open file: ${resolved}`);
  }
  try {
    const info = await fd.stat();
    if (!info.isFile()) throw new CliInputError('not-a-file', `Path is not a regular file: ${resolved}`);
    if (info.size > STREAM_MAX_BYTES) {
      throw new CliInputError(
        'payload-too-large',
        `File exceeds ${STREAM_MAX_BYTES} byte stream limit (${info.size} bytes).`,
      );
    }
    const buf = Buffer.alloc(STREAM_MAX_BYTES + 1);
    let size = 0;
    while (size < buf.length) {
      const { bytesRead } = await fd.read(buf, size, buf.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > STREAM_MAX_BYTES) {
      throw new CliInputError('payload-too-large', `File exceeds ${STREAM_MAX_BYTES} byte stream limit.`);
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size));
    } catch {
      throw new CliInputError('invalid-utf8', `File is not valid UTF-8: ${resolved}`);
    }
    try {
      return { resolved, parsed: JSON.parse(text) };
    } catch {
      // Do not echo raw JSON snippets from potentially sensitive files.
      throw new CliInputError('invalid-json', `Invalid JSON syntax in ${resolved}.`);
    }
  } finally {
    await fd.close();
  }
}

/**
 * Accepts either a full session envelope `{ sessionId, title?, lesson }`
 * or a bare Lesson DSL object `{ title, nodes, edges, steps, ... }`.
 * Runs full structural, diagram, node-link, term-link, session, and stream-publish
 * envelope validation so anything accepted by `validate` is guaranteed publishable by `draw`.
 */
export async function loadAndValidateInput(filePath, { streamId: explicitId } = {}) {
  const { resolved, parsed } = await readBoundedJson(filePath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliInputError('invalid-root', 'Root JSON value must be an object (a Lesson DSL object or { sessionId, title?, lesson }).');
  }

  const streamId = deriveStreamId(resolved, parsed, explicitId);
  const isEnvelope = 'lesson' in parsed;
  const rawLesson = isEnvelope ? parsed.lesson : parsed;
  if (!rawLesson || typeof rawLesson !== 'object' || Array.isArray(rawLesson)) {
    throw new CliInputError('invalid-lesson', '"lesson" must be a JSON object.');
  }

  let normalizedLesson;
  try {
    normalizedLesson = validateLesson(rawLesson);
    checkDiagrams(normalizedLesson);
    checkNodeLinks(normalizedLesson);
    checkTermLinks(normalizedLesson);
  } catch (cause) {
    throw new CliInputError('invalid-lesson', cause?.message || 'Lesson validation failed.');
  }

  const sessionId = typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
    ? parsed.sessionId.trim()
    : streamId;
  if (!streamIdOK(sessionId)) {
    throw new CliInputError(
      'invalid-session-id',
      `Invalid sessionId "${sessionId}". Must match ^[A-Za-z0-9_-]{1,128}$ (no whitespace).`,
    );
  }

  const candidateSession = isEnvelope
    ? { ...parsed, sessionId, lesson: normalizedLesson }
    : { sessionId, title: normalizedLesson.title, lesson: normalizedLesson };

  let validatedSession;
  try {
    validatedSession = validateCourseSession(candidateSession);
  } catch (cause) {
    throw new CliInputError(cause?.code || 'invalid-session', cause?.message || 'Session validation failed.');
  }

  const revision = await streamCourseRevision(validatedSession.lesson);

  // Validate against the exact publish wire envelope (including max-length publisher/epoch/baseRevision)
  // so `validate` and `draw` enforce the exact same byte & schema ceiling.
  let enveloped;
  try {
    enveloped = parseStreamPublish({
      schemaVersion: 1,
      kind: 'snapshot',
      epoch: '00000000-0000-4000-8000-000000000000',
      publisherId: 'turing-cli-local',
      baseRevision: '0'.repeat(64),
      courseRevision: revision,
      session: validatedSession,
    });
  } catch (cause) {
    throw new CliInputError(cause?.code || 'invalid-session', cause?.message || 'Stream publish validation failed.');
  }

  const envelopeBytes = new TextEncoder().encode(JSON.stringify(enveloped)).byteLength;
  if (envelopeBytes > STREAM_MAX_BYTES) {
    throw new CliInputError(
      'payload-too-large',
      `Publish payload exceeds ${STREAM_MAX_BYTES} byte stream limit (${envelopeBytes} bytes including envelope).`,
    );
  }

  const lesson = enveloped.session.lesson;
  const warnings = lintLessonQuality(rawLesson, lesson);
  const points = (lesson.steps ?? []).reduce((sum, s) => sum + (Array.isArray(s.points) ? s.points.length : 0), 0);

  return {
    file: resolved,
    streamId,
    session: enveloped.session,
    revision,
    warnings,
    stats: {
      title: lesson.title,
      diagrams: lessonDiagrams(lesson).length,
      nodes: lesson.nodes?.length ?? 0,
      edges: lesson.edges?.length ?? 0,
      groups: lesson.groups?.length ?? 0,
      steps: lesson.steps?.length ?? 0,
      points,
      bytes: envelopeBytes,
    },
  };
}
