export type DeckWheelState = {
  acc: number;
  lastAt: number;
  cooldownUntil: number;
  latchedDir: -1 | 0 | 1;
};

export type DeckWheelInput = {
  deltaX: number;
  deltaY: number;
  deltaMode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  hasPrev: boolean;
  hasNext: boolean;
  now: number;
};

export type DeckWheelDecision = {
  action: 'ignore' | 'native' | 'consume' | 'step';
  dir?: -1 | 1;
  preventDefault: boolean;
};

const IDLE_RESET_MS = 280;
const COOLDOWN_MS = 260;
const GESTURE_GAP_MS = 140;
const UNSCROLLABLE_THRESHOLD = 40;
const EDGE_THRESHOLD = 96;

export function createDeckWheelState(): DeckWheelState {
  return { acc: 0, lastAt: 0, cooldownUntil: 0, latchedDir: 0 };
}

function normalizeDelta(delta: number, mode: number | undefined, pageSize: number): number {
  if (!Number.isFinite(delta)) return 0;
  if (mode === 1) return delta * 16;
  if (mode === 2) return delta * Math.max(1, pageSize);
  return delta;
}

/**
 * Decide how a wheel gesture over a deck lecture card should behave:
 * - Middle of scrollable content: let native scrolling run untouched (while preserving any active same-direction gesture latch).
 * - Unscrollable short card (all subpoints fit on screen): accumulate wheel delta and step subpoints.
 * - Scrollable card already at top/bottom edge: require a deliberate extra push before stepping.
 * - After a step, latch the same-direction gesture until a quiet gap + cooldown elapse so trackpad momentum never double-skips.
 */
export function decideDeckWheel(state: DeckWheelState, input: DeckWheelInput): DeckWheelDecision {
  if (input.ctrlKey || input.metaKey || input.shiftKey) return { action: 'ignore', preventDefault: false };
  const dy = normalizeDelta(input.deltaY, input.deltaMode, input.clientHeight);
  const dx = normalizeDelta(input.deltaX, input.deltaMode, input.clientHeight);
  if (!dy || Math.abs(dy) <= Math.abs(dx)) return { action: 'ignore', preventDefault: false };

  const unscrollable = input.scrollHeight <= input.clientHeight + 2;
  const atTop = input.scrollTop <= 1;
  const atBottom = input.scrollTop + input.clientHeight >= input.scrollHeight - 2;
  const wantDir: -1 | 1 = dy > 0 ? 1 : -1;
  const canStep = wantDir > 0 ? input.hasNext : input.hasPrev;
  const pushingPastEdge = (wantDir < 0 && atTop && input.hasPrev) || (wantDir > 0 && atBottom && input.hasNext);

  if (!unscrollable && !pushingPastEdge) {
    state.acc = 0;
    if (state.latchedDir !== 0) {
      const sameDir = wantDir === state.latchedDir;
      const withinCooldown = input.now < state.cooldownUntil;
      const withinTail = sameDir && input.now - state.lastAt <= GESTURE_GAP_MS;
      if (!withinCooldown && !withinTail) state.latchedDir = 0;
    }
    state.lastAt = input.now;
    return { action: 'native', preventDefault: false };
  }

  if (state.latchedDir !== 0) {
    const sameDir = wantDir === state.latchedDir;
    const withinCooldown = input.now < state.cooldownUntil;
    const withinTail = sameDir && input.now - state.lastAt <= GESTURE_GAP_MS;
    if (withinCooldown || withinTail) {
      state.acc = 0;
      if (sameDir) state.lastAt = input.now;
      return { action: 'consume', preventDefault: true };
    }
    state.latchedDir = 0;
  }

  if (input.now - state.lastAt > IDLE_RESET_MS || (state.acc !== 0 && Math.sign(state.acc) !== Math.sign(dy))) {
    state.acc = 0;
  }
  state.lastAt = input.now;

  if (!canStep) {
    state.acc = 0;
    return { action: 'consume', preventDefault: unscrollable };
  }

  state.acc += dy;
  const threshold = unscrollable ? UNSCROLLABLE_THRESHOLD : EDGE_THRESHOLD;
  if (Math.abs(state.acc) >= threshold) {
    state.acc = 0;
    state.cooldownUntil = input.now + COOLDOWN_MS;
    state.latchedDir = wantDir;
    return { action: 'step', dir: wantDir, preventDefault: true };
  }

  return { action: 'consume', preventDefault: unscrollable };
}
