#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  DEFAULT_PORT,
  listStoredStreams,
  resolveHomeDir,
  serverLogPath,
} from '../src/store.mjs';
import { CliInputError, loadAndValidateInput } from '../src/validate.mjs';
import { createLocalTuringServer, resolveAssetsDir } from '../src/server.mjs';
import {
  buildViewerUrl,
  ensureLocalServer,
  findRunningServer,
  openInBrowser,
  publishAndWatch,
  publishOnce,
  stopLocalServer,
} from '../src/daemon.mjs';
import { renderGuide } from '../src/guide.mjs';

const CLI_BIN = fileURLToPath(import.meta.url);

function readVersion() {
  for (const rel of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
      if (typeof pkg.version === 'string') return pkg.version;
    } catch {
      // Try next location
    }
  }
  return '0.1.0';
}

const VERSION = readVersion();

export const HELP_TEXT = `Turing CLI v${VERSION} — Break down complex structures into step-by-step hand-drawn diagrams.

Usage:
  turing <command> [options]

Commands:
  guide [section]                       Print the concise breakdown method, layout budget, and workflow.
                                        Sections: --method | --layout | --workflow | --schema | --example | --all
  validate <file.json> [--strict] [--json]
                                        Validate schema, links, and quality diagnostics.
                                        --strict fails on schema errors and strict warnings (advisory exits 0).
  draw <file.json> [options]            Validate, ensure local server is running, push diagram, and print URL.
  serve [--port N] [--daemon]           Start the local single-port viewer & SSE relay (127.0.0.1 only).
  list [--json]                         List locally saved diagrams and their URLs.
  status [--json]                       Show local server status, port, PID, and saved diagram count.
  stop                                  Stop the background local Turing server.

Options for \`turing draw\`:
  --id <streamId>    Stable diagram slug (reuse on follow-ups to update open tabs in place).
  --port <port>      Target local port (default: reuse running server or ${DEFAULT_PORT}).
  --watch            Keep running and live-update the browser whenever <file.json> changes.
  --open             Open the diagram URL in your default browser.
  --json             Print machine-readable JSON output.

Global options:
  -h, --help         Show this help.
  -v, --version      Show CLI version.

For AI agents:
  1. Run \`turing guide\` first (compact breakdown rules + layout budget).
  2. Run \`turing guide --example\` (2-diagram reference JSON) or \`--schema\` on demand.
  3. Run \`turing validate <file.json> --strict\`, then \`turing draw\` and inspect before sharing the URL.
`;

function parsePort(raw) {
  if (!/^[0-9]+$/.test(String(raw ?? ''))) {
    throw new CliInputError('invalid-port', `Invalid port "${raw}". Expected an integer between 1 and 65535.`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new CliInputError('invalid-port', `Port out of range: ${raw}. Expected 1..65535.`);
  }
  return value;
}

function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KiB`;
}

function parseFlags(argv, { valueFlags = new Set(), boolFlags = new Set() } = {}) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (boolFlags.has(name)) {
        if (eq >= 0) throw new CliInputError('invalid-arguments', `Option --${name} does not take a value.`);
        flags[name] = true;
      } else if (valueFlags.has(name)) {
        const val = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
        if (val === undefined || (eq < 0 && val.startsWith('--'))) {
          throw new CliInputError('invalid-arguments', `Option --${name} requires a value.`);
        }
        flags[name] = val;
      } else {
        throw new CliInputError('unknown-option', `Unknown option: --${name}`);
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else if (arg === '-v') {
      flags.version = true;
    } else if (arg.startsWith('-')) {
      throw new CliInputError('unknown-option', `Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

async function cmdGuide(argv) {
  const { flags, positional } = parseFlags(argv, {
    boolFlags: new Set(['method', 'layout', 'schema', 'example', 'workflow', 'all', 'help']),
  });
  if (flags.help) {
    process.stdout.write('Usage: turing guide [--method | --layout | --schema | --example | --workflow | --all]\n');
    return;
  }
  if (positional.length) {
    throw new CliInputError('invalid-arguments', `Unexpected argument for guide: ${positional[0]}`);
  }
  const selected = ['method', 'layout', 'schema', 'example', 'workflow', 'all'].filter(k => flags[k]);
  if (selected.length > 1) {
    throw new CliInputError('invalid-arguments', 'Pass at most one section flag to `turing guide`.');
  }
  const section = selected[0] === 'all' ? 'full' : (selected[0] ?? 'default');
  process.stdout.write(renderGuide(section));
}

async function cmdValidate(argv) {
  const { flags, positional } = parseFlags(argv, {
    valueFlags: new Set(['id']),
    boolFlags: new Set(['strict', 'json', 'help']),
  });
  if (flags.help) {
    process.stdout.write('Usage: turing validate <file.json> [--id <streamId>] [--strict] [--json]\n');
    return;
  }
  if (positional.length !== 1) {
    throw new CliInputError('invalid-arguments', 'Usage: turing validate <file.json> [--strict] [--json]');
  }
  const result = await loadAndValidateInput(positional[0], { streamId: flags.id });
  const strictViolations = result.warnings.filter(w => w.severity === 'strict');
  const ok = !(flags.strict && strictViolations.length > 0);
  if (flags.json) {
    process.stdout.write(JSON.stringify({
      ok,
      strict: Boolean(flags.strict),
      file: result.file,
      streamId: result.streamId,
      revision: result.revision,
      stats: result.stats,
      warnings: result.warnings,
    }, null, 2) + '\n');
    if (!ok) process.exitCode = 1;
    return;
  }
  const s = result.stats;
  const warnSummary = result.warnings.length ? ` · ${result.warnings.length} warning(s)` : '';
  process.stdout.write(
    `${ok ? 'OK' : 'FAIL (strict)'} · "${s.title}" · ${s.diagrams} diagram(s) · ${s.nodes} nodes · ${s.edges} edges · ${s.steps} steps (${s.points} points) · ${formatBytes(s.bytes)}${warnSummary}\n`,
  );
  for (const w of result.warnings) {
    process.stderr.write(`  [${w.severity}:${w.code}] ${w.path}: ${w.message}\n    Fix: ${w.fix}\n`);
  }
  if (!ok) process.exitCode = 1;
}

async function cmdServe(argv, homeDir) {
  const { flags, positional } = parseFlags(argv, {
    valueFlags: new Set(['port', 'assets']),
    boolFlags: new Set(['daemon', 'help']),
  });
  if (flags.help) {
    process.stdout.write(`Usage: turing serve [--port <port>] [--daemon]\n`);
    return;
  }
  if (positional.length) {
    throw new CliInputError('invalid-arguments', `Unexpected argument for serve: ${positional[0]}`);
  }
  const explicitPort = flags.port !== undefined ? parsePort(flags.port) : undefined;
  const app = await createLocalTuringServer({
    homeDir,
    assetsDir: flags.assets,
    version: VERSION,
  });

  const bound = await app.listen(explicitPort ?? DEFAULT_PORT, {
    fallbackRandom: explicitPort === undefined,
  });

  let stopping = false;
  let resolveDone;
  const done = new Promise(r => { resolveDone = r; });
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void app.close().catch(() => { process.exitCode = 1; }).finally(() => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      resolveDone();
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  process.stdout.write(
    flags.daemon
      ? `[turing-local] pid=${process.pid} origin=${bound.origin} home=${homeDir}\n`
      : `Turing local server running at ${bound.origin}\nPress Ctrl+C to stop.\n`,
  );
  await done;
}

async function cmdDraw(argv, homeDir) {
  const { flags, positional } = parseFlags(argv, {
    valueFlags: new Set(['id', 'port', 'assets']),
    boolFlags: new Set(['watch', 'open', 'json', 'help']),
  });
  if (flags.help) {
    process.stdout.write('Usage: turing draw <file.json> [--id <streamId>] [--port <port>] [--watch] [--open] [--json]\n');
    return;
  }
  if (positional.length !== 1) {
    throw new CliInputError('invalid-arguments', 'Usage: turing draw <file.json> [--id <streamId>] [--watch] [--open] [--json]');
  }
  const port = flags.port !== undefined ? parsePort(flags.port) : undefined;
  // Validate input & resolve viewer assets before touching background server.
  const loaded = await loadAndValidateInput(positional[0], { streamId: flags.id });
  const assetsDir = await resolveAssetsDir(flags.assets);

  const serverInfo = await ensureLocalServer({
    homeDir,
    cliBin: CLI_BIN,
    assetsDir,
    port,
  });

  const url = buildViewerUrl(serverInfo.origin, loaded.streamId);

  if (flags.watch) {
    let opened = false;
    await publishAndWatch({
      origin: serverInfo.origin,
      streamId: loaded.streamId,
      filePath: loaded.file,
      initialSession: loaded.session,
      onEvent: ev => {
        if (ev.type === 'ready') {
          if (flags.json) {
            process.stdout.write(JSON.stringify({ ok: true, event: 'ready', url, streamId: loaded.streamId, revision: ev.revision, stats: loaded.stats }) + '\n');
          } else {
            process.stdout.write(`${url}\nWatching ${loaded.file} (Ctrl+C to stop)...\n`);
          }
          if (flags.open && !opened) { opened = true; openInBrowser(url); }
        } else if (ev.type === 'updated') {
          if (flags.json) {
            process.stdout.write(JSON.stringify({ ok: true, event: 'updated', url, streamId: loaded.streamId, revision: ev.revision, stats: ev.stats }) + '\n');
          } else {
            process.stdout.write(`Updated ${loaded.streamId} (${ev.revision.slice(0, 8)}) · ${ev.stats.steps} steps\n`);
          }
        } else if (ev.type === 'error') {
          process.stderr.write(`Watch error: ${ev.message}\n`);
        }
      },
    });
    return;
  }

  const published = await publishOnce({
    origin: serverInfo.origin,
    streamId: loaded.streamId,
    session: loaded.session,
  });

  if (flags.open) openInBrowser(url);

  if (flags.json) {
    process.stdout.write(JSON.stringify({
      ok: true,
      url,
      streamId: loaded.streamId,
      revision: published.courseRevision,
      server: { pid: serverInfo.pid, port: serverInfo.port, started: serverInfo.started },
      stats: loaded.stats,
      warnings: loaded.warnings,
    }, null, 2) + '\n');
    return;
  }

  const s = loaded.stats;
  const warnHint = loaded.warnings.length
    ? ` · ${loaded.warnings.length} quality warning(s) — run \`turing validate\` to inspect`
    : '';
  process.stdout.write(`${url}\n`);
  process.stderr.write(
    `Published "${s.title}" (stream=${loaded.streamId}, ${s.diagrams} diagram(s), ${s.nodes} nodes, ${s.steps} steps, rev=${published.courseRevision.slice(0, 8)})${warnHint}\n`,
  );
}

async function cmdList(argv, homeDir) {
  const { flags, positional } = parseFlags(argv, { boolFlags: new Set(['json', 'help']) });
  if (flags.help) {
    process.stdout.write('Usage: turing list [--json]\n');
    return;
  }
  if (positional.length) {
    throw new CliInputError('invalid-arguments', `Unexpected argument for list: ${positional[0]}`);
  }
  const [running, streams] = await Promise.all([
    findRunningServer(homeDir),
    listStoredStreams(homeDir),
  ]);
  const enriched = streams.map(item => ({
    ...item,
    url: running ? buildViewerUrl(running.origin, item.streamId) : null,
  }));
  if (flags.json) {
    process.stdout.write(JSON.stringify({
      ok: true,
      running: Boolean(running),
      origin: running?.origin ?? null,
      streams: enriched,
    }, null, 2) + '\n');
    return;
  }
  if (!enriched.length) {
    process.stdout.write('No local diagrams yet. Run `turing guide` and `turing draw <file.json>` to create one.\n');
    return;
  }
  for (const item of enriched) {
    const loc = item.url ? ` · ${item.url}` : '';
    process.stdout.write(`${item.streamId}\t"${item.title}"\t${item.stepCount} steps\t${item.updatedAt}${loc}\n`);
  }
}

async function cmdStatus(argv, homeDir) {
  const { flags, positional } = parseFlags(argv, { boolFlags: new Set(['json', 'help']) });
  if (flags.help) {
    process.stdout.write('Usage: turing status [--json]\n');
    return;
  }
  if (positional.length) {
    throw new CliInputError('invalid-arguments', `Unexpected argument for status: ${positional[0]}`);
  }
  const [running, streams] = await Promise.all([
    findRunningServer(homeDir),
    listStoredStreams(homeDir),
  ]);
  const payload = {
    ok: true,
    version: VERSION,
    homeDir,
    logFile: serverLogPath(homeDir),
    running: Boolean(running),
    server: running ? { pid: running.pid, port: running.port, origin: running.origin, version: running.version, startedAt: running.startedAt } : null,
    savedDiagrams: streams.length,
  };
  if (flags.json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }
  if (running) {
    process.stdout.write(`Running · ${running.origin} (pid ${running.pid}, v${running.version}) · ${streams.length} saved diagram(s)\n`);
  } else {
    process.stdout.write(`Stopped · ${streams.length} saved diagram(s) in ${homeDir}\n`);
  }
}

async function cmdStop(argv, homeDir) {
  const { flags, positional } = parseFlags(argv, { boolFlags: new Set(['json', 'help']) });
  if (flags.help) {
    process.stdout.write('Usage: turing stop [--json]\n');
    return;
  }
  if (positional.length) {
    throw new CliInputError('invalid-arguments', `Unexpected argument for stop: ${positional[0]}`);
  }
  const result = await stopLocalServer(homeDir);
  if (flags.json) {
    process.stdout.write(JSON.stringify({ ok: true, ...result }, null, 2) + '\n');
    return;
  }
  if (result.stopped) {
    process.stdout.write(`Stopped Turing local server (pid ${result.pid}, port ${result.port}).\n`);
  } else {
    process.stdout.write('Turing local server is not running.\n');
  }
}

export async function runCli(argv = process.argv.slice(2), env = process.env) {
  const homeDir = resolveHomeDir(env);
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(HELP_TEXT);
    return;
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  switch (command) {
    case 'guide': return await cmdGuide(rest);
    case 'validate': return await cmdValidate(rest);
    case 'draw': return await cmdDraw(rest, homeDir);
    case 'serve': return await cmdServe(rest, homeDir);
    case 'list': return await cmdList(rest, homeDir);
    case 'status': return await cmdStatus(rest, homeDir);
    case 'stop': return await cmdStop(rest, homeDir);
    default:
      throw new CliInputError('unknown-command', `Unknown command "${command}". Run \`turing --help\` for usage.`);
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
  }
}

if (isDirectRun()) {
  runCli().catch(cause => {
    const jsonMode = process.argv.includes('--json');
    const code = cause?.code || 'cli-error';
    const message = cause?.message || 'Unexpected CLI error';
    if (jsonMode) {
      process.stdout.write(JSON.stringify({ ok: false, code, error: message }) + '\n');
    } else {
      process.stderr.write(`Error (${code}): ${message}\n`);
    }
    process.exitCode = 1;
  });
}
