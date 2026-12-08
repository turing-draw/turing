#!/usr/bin/env node
import { watchFile, unwatchFile } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CourseStreamPublisher, CourseStreamPublisherError, validatePublisherEndpoint } from './lib/course-stream-publisher.mjs';
import { STREAM_MAX_BYTES } from '../worker/stream-protocol.mjs';

export const usage = `Usage: node scripts/publish-course-stream.mjs --endpoint http://127.0.0.1:8787/api/streams/demo/ --file /explicit/path/session.json [--watch] [--once] [--token-env NAME]

The file must contain {sessionId, lesson, title?}. Keep running to serve new viewers.
--watch  Re-read only this explicitly selected JSON file when it changes.
--once   Publish one full snapshot and exit; new viewers will need a live publisher.
--token-env NAME  Read a 32-256 character base64url Bearer key from only this process environment variable.
Non-loopback HTTPS requires --token-env. Loopback may omit authentication.
No .env or credential files, literal token arguments, login, redirects, or credential URLs.
`;
export function parseArguments(argv) {
  const options = { watch: false, once: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--watch' || arg === '--once') {
      const key = arg.slice(2); if (options[key]) throw new CourseStreamPublisherError('duplicate-option');
      options[key] = true;
    } else if (arg === '--endpoint' || arg === '--file' || arg === '--token-env') {
      const key = arg === '--token-env' ? 'tokenEnv' : arg.slice(2);
      if (options[key] || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new CourseStreamPublisherError('invalid-arguments');
      options[key] = argv[++i];
    } else throw new CourseStreamPublisherError('unknown-option');
  }
  if (!options.endpoint || !options.file || (options.once && options.watch)) throw new CourseStreamPublisherError('invalid-arguments');
  const url = validatePublisherEndpoint(options.endpoint);
  if (options.tokenEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(options.tokenEnv)) throw new CourseStreamPublisherError('invalid-token-env-name');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !options.tokenEnv) throw new CourseStreamPublisherError('token-env-required');
  if (!/\.json$/i.test(options.file) || /^\.env/i.test(basename(options.file))) throw new CourseStreamPublisherError('session-json-file-required');
  options.file = resolve(options.file);
  return options;
}

// Read only the explicitly selected process variable, once, before any source read or network request.
// Neither the returned provider nor its token is attached to options, diagnostics, URLs, or course data.
export function createPublisherHeaders(tokenEnv, environment = process.env) {
  if (tokenEnv === undefined) return () => ({});
  if (typeof tokenEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(tokenEnv)) throw new CourseStreamPublisherError('invalid-token-env-name');
  let token;
  try { token = environment[tokenEnv]; } catch { throw new CourseStreamPublisherError('token-env-unavailable'); }
  if (token === undefined) throw new CourseStreamPublisherError('token-env-missing');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new CourseStreamPublisherError('invalid-publish-token');
  return () => ({ authorization: `Bearer ${token}` });
}

// Remote error strings are untrusted and may echo credentials. Only these fixed, short codes reach stderr.
const visibleErrors = new Set(['invalid-arguments', 'duplicate-option', 'unknown-option', 'invalid-endpoint',
  'invalid-token-env-name', 'token-env-required', 'token-env-unavailable', 'token-env-missing', 'invalid-publish-token',
  'session-json-file-required', 'invalid-session-file', 'invalid-session-json', 'invalid-session', 'invalid-lesson',
  'payload-too-large', 'payload-too-deep', 'forbidden-field', 'session-title-mismatch', 'unauthorized', 'forbidden',
  'publisher-busy', 'base-revision-mismatch', 'session-mismatch', 'epoch-mismatch', 'snapshot-required',
  'rate-limited', 'relay-unavailable', 'invalid-context', 'invalid-response', 'invalid-control-event',
  'invalid-control-stream', 'response-too-large', 'request-timeout', 'control-disconnected', 'control-not-ready',
  'http-401', 'http-403', 'http-404', 'http-429', 'http-503', 'transport-error', 'reconnect-limit',
  'publisher-stopped', 'publish-queue-full', 'redirect-not-allowed']);
export const publisherCLIErrorCode = code => visibleErrors.has(code) ? code : 'request-failed';

// Bound the actual read, not just a racy pre-read stat. No directories or credential files are searched.
export async function readSessionFile(file) {
  const fd = await open(file, 'r');
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > STREAM_MAX_BYTES) throw new CourseStreamPublisherError('invalid-session-file');
    const bytes = Buffer.alloc(STREAM_MAX_BYTES + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await fd.read(bytes, size, bytes.length - size, null);
      if (!bytesRead) break; size += bytesRead;
    }
    if (size > STREAM_MAX_BYTES) throw new CourseStreamPublisherError('payload-too-large');
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))); }
    catch { throw new CourseStreamPublisherError('invalid-session-json'); }
  } finally { await fd.close(); }
}

export async function runPublisherCLI(argv = process.argv.slice(2), { environment = process.env, fetch: fetcher } = {}) {
  const options = parseArguments(argv);
  if (options.help) { process.stdout.write(usage); return; }
  const headers = createPublisherHeaders(options.tokenEnv, environment);
  const session = await readSessionFile(options.file);
  const abort = new AbortController(); let publisher, watching = false, pending = false, reading = false, previousStatus = '';
  let finish; const finished = new Promise(resolveDone => { finish = resolveDone; });
  const stop = () => { abort.abort(); finish(); };
  const onStatus = status => {
    const text = `${status.state}${status.reason ? ` (${publisherCLIErrorCode(status.reason)})` : ''}`;
    if (text !== previousStatus) { process.stderr.write(`Course stream: ${text}\n`); previousStatus = text; }
    if (status.state === 'conflict' || status.state === 'failed') { process.exitCode = 1; stop(); }
  };
  const reload = async () => {
    pending = true;
    if (reading || abort.signal.aborted) return;
    reading = true;
    try {
      while (pending && !abort.signal.aborted) {
        pending = false;
        try { await publisher.publishSnapshot(await readSessionFile(options.file)); }
        catch (cause) {
          if (!abort.signal.aborted) process.stderr.write(`Course stream: file update not published (${cause instanceof CourseStreamPublisherError ? publisherCLIErrorCode(cause.code) : 'file-read-failed'}).\n`);
        }
      }
    } finally { reading = false; }
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    publisher = new CourseStreamPublisher({ endpoint: options.endpoint, session, headers, fetch: fetcher, signal: abort.signal, onStatus });
    await publisher.start();
    process.stdout.write('Full snapshot accepted by relay. This is not a viewer delivery acknowledgment.\n');
    if (options.once) return;
    if (options.watch) {
      watchFile(options.file, { interval: 500 }, (current, previous) => {
        if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size || current.ino !== previous.ino) void reload();
      });
      watching = true;
      // Catch an edit between the initial read and watcher registration without discovering another file.
      await reload();
    }
    await finished;
  } finally {
    if (watching) unwatchFile(options.file);
    publisher?.stop(); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runPublisherCLI().catch(cause => {
    // Never print a native fs/fetch error: it may contain a source path, URL, or credentials.
    process.stderr.write(`Course stream failed: ${cause instanceof CourseStreamPublisherError ? publisherCLIErrorCode(cause.code) : 'file-or-transport-error'}\n`);
    process.exitCode = 1;
  });
}
