import { appendFile, writeFile } from 'node:fs/promises';
import defaultPolicy from '../e2e/release-policy.json' with { type: 'json' };

export const EXPECTED_AIM_ASSERTIONS = Object.freeze([
  'card', 'pointer', 'station_008', 'station_009', 'station_010', 'station_011', 'scrollable', 'secOffset',
]);

function isKnownOcclusion(failure, policy) {
  const rule = policy?.knownFailure;
  if (!rule || failure?.errorName !== rule.errorName || failure.errorCode !== rule.errorCode
    || failure.failureKind !== rule.failureKind || typeof failure.error !== 'string') return false;

  // Only this first-line assertion comes from point_02_07, after the desktop loop completed.
  const line = failure.error.split('\n', 1)[0];
  const prefix = `${rule.errorName} [${rule.errorCode}]: ${rule.messagePrefix}（`;
  if (!line.startsWith(prefix) || !line.endsWith('）')) return false;
  try {
    const box = JSON.parse(line.slice(prefix.length, -1));
    // The same assertion also fires for off-screen or missing boxes. Only occlusion is allowed.
    return box?.id === rule.box && Number.isFinite(box.on) && box.on >= 0.95
      && Number.isFinite(box.under) && box.under > 0;
  } catch {
    return false;
  }
}

function hasFailureFields(record) {
  return ['error', 'errorName', 'errorCode', 'failureKind'].some(key => Object.hasOwn(record, key));
}

function aimDecision(row, policy) {
  if (!Array.isArray(row.assertions) || row.screenshotError !== undefined
    || (row.browserErrors !== undefined && (!Array.isArray(row.browserErrors) || row.browserErrors.length))) return 'blocking';

  const missing = new Set(EXPECTED_AIM_ASSERTIONS);
  let occlusion;
  for (const item of row.assertions) {
    if (!missing.delete(item?.id)) return 'blocking';
    if (item.status === 'pass' && !hasFailureFields(item)) continue;
    if (item.status !== 'fail' || item.id !== 'station_011' || !isKnownOcclusion(item, policy)) return 'blocking';
    occlusion = item;
  }
  if (missing.size) return 'blocking';
  if (!occlusion) return row.ok === true && !hasFailureFields(row) ? 'pass' : 'blocking';
  return row.ok === false && row.name === policy?.knownFailure?.spec && isKnownOcclusion(row, policy) && row.error === occlusion.error
    ? 'allowed' : 'blocking';
}

export function classifyReleaseResults(results, policy = defaultPolicy) {
  const allowed = [], blocking = [];
  for (const result of results) {
    if (result?.name !== 'deck-card-aim') {
      if (!result?.name || result.ok !== true) blocking.push(result);
      continue;
    }
    const decision = aimDecision(result, policy);
    if (decision === 'allowed') allowed.push(result);
    if (decision === 'blocking') blocking.push(result);
  }
  return { allowed, blocking, requiredGreen: blocking.length === 0 };
}

function releaseFailureSummary({ allowed, blocking, requiredGreen }, policy) {
  if (!allowed.length) return '';
  const { spec, viewport, point, box } = policy.knownFailure;
  return [
    `### ALLOWED_FAILURE · ${policy.id}`, '',
    `本次 e2e required ${requiredGreen ? '通过' : `未通过（${blocking.length} 项阻塞）`}，${allowed.length} 项已记录的允许失败。`,
    '', `${spec} / ${viewport} / ${point} / ${box}`, '',
    `授权依据 ${policy.authorization}`, '', `恢复事项 ${policy.restore}`,
    ...allowed.map(row => `\n\`\`\`text\n${row.error}${row.screenshot ? '\n截图 ' + row.screenshot : ''}\n\`\`\``), '',
  ].join('\n');
}

export async function writeReleaseReport(results, env, policy = defaultPolicy) {
  const gate = classifyReleaseResults(results, policy);
  if (env.E2E_RESULTS) {
    const releaseGate = { policy: policy.id, requiredGreen: gate.requiredGreen,
      allowed: gate.allowed.map(row => row.name), blocking: gate.blocking.map(row => row.name) };
    await writeFile(env.E2E_RESULTS, JSON.stringify({ complete: true, results, releaseGate }, null, 2) + '\n');
  }
  const summary = releaseFailureSummary(gate, policy);
  if (summary) {
    if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary + '\n');
    if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, 'recorded_failure=true\n');
  }
  return { requiredGreen: gate.requiredGreen, summary };
}
