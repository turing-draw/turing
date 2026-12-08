// Ordinary framing and reader-card avoidance share one camera per canvas.
const active = new WeakMap<object, AbortController>();
type RenderCamera = { navigation: object; owner: AbortSignal; pending: boolean; remeasure?: () => void };
const renders = new WeakMap<object, RenderCamera>();

export function beginCamera(api: object, plan?: { navigation: object; primary: boolean }): AbortSignal {
  const previous = active.get(api);
  const next = new AbortController();
  active.set(api, next);
  if (plan) renders.set(api, { navigation: plan.navigation, owner: next.signal, pending: plan.primary });
  previous?.abort();
  return next.signal;
}

/** A late completion or cleanup belongs only to the render that registered it. */
export function finishCameraPlan(api: object, owner: AbortSignal, completed: boolean) {
  const plan = renders.get(api);
  if (plan?.owner !== owner) return;
  if (!completed) { renders.delete(api); return; }
  plan.pending = false;
  const remeasure = plan.remeasure;
  plan.remeasure = undefined;
  remeasure?.();
}

export function deckCameraReady(api: object, navigation: object, remeasure?: () => void) {
  const plan = renders.get(api);
  if (plan?.navigation !== navigation) return false;
  if (plan.pending && remeasure) plan.remeasure = remeasure;
  return !plan.pending;
}

export function cancelCamera(api: object) {
  const previous = active.get(api);
  active.delete(api);
  renders.delete(api);
  previous?.abort();
}
