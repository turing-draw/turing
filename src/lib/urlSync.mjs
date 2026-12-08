// Deep-link URL encoding and standalone replaceState synchronization.
import { isOverviewPoint } from './lesson.mjs';

/**
 * Convert current reading position (stepId, pointId, overview) to 1-based URL params.
 * - overview=true -> { step: 0, point: null } (full diagram overview)
 * - normal point -> { step: N, point: M } (1-based among non-overview points)
 * - step overview on a step that has normal points -> { step: N, point: 0 }
 * - step overview on a step without normal points -> { step: N, point: null }
 */
export function positionToParams(steps, stepId, pointId, overview = false) {
  if (overview) return { step: 0, point: null };
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const stepIndex = steps.findIndex(step => step.id === stepId);
  if (stepIndex < 0) return null;
  const step = steps[stepIndex];
  const normal = (step.points ?? []).filter(point => !isOverviewPoint(point));
  if (pointId !== null && pointId !== undefined) {
    const pointIndex = normal.findIndex(point => point.id === pointId);
    if (pointIndex >= 0) return { step: stepIndex + 1, point: pointIndex + 1 };
  }
  return { step: stepIndex + 1, point: normal.length ? 0 : null };
}

/**
 * Build a shareable position URL preserving existing query params and hash.
 */
export function buildPositionUrl(currentHref, steps, stepId, pointId, overview = false) {
  const pos = positionToParams(steps, stepId, pointId, overview);
  if (!pos) return currentHref;
  const url = new URL(currentHref);
  url.searchParams.set('step', String(pos.step));
  if (pos.point !== null) url.searchParams.set('point', String(pos.point));
  else url.searchParams.delete('point');
  return url.toString();
}

/**
 * Update the browser URL via replaceState without pushing history entries or
 * disturbing history.state, other query params, or hash. Skips if unchanged.
 */
export function syncDeepLinkUrl(loc, historyObj, steps, stepId, pointId, overview = false) {
  if (!loc?.href || typeof historyObj?.replaceState !== 'function') return false;
  const next = buildPositionUrl(loc.href, steps, stepId, pointId, overview);
  if (next === loc.href) return false;
  try {
    historyObj.replaceState(historyObj.state ?? null, '', next);
    return true;
  } catch {
    return false;
  }
}
