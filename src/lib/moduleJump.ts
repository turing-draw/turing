export type ModuleJumpTimers = {
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
};

const defaultTimers: ModuleJumpTimers = {
  setTimeout: (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

/** 实时更新等待标签跳转的镜头和闪烁；取消或超时也会释放等待者。 */
export function createModuleJump(timers: ModuleJumpTimers = defaultTimers) {
  let cameraDone = false, flashDone = false, done = false;
  let resolveFinished!: () => void;
  const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
  let timer: unknown;
  let timerActive = false;
  const settle = () => {
    if (done) return;
    done = true;
    if (timerActive) timers.clearTimeout(timer);
    timerActive = false;
    resolveFinished();
  };
  timer = timers.setTimeout(settle, 5000);
  timerActive = true;
  // 也允许注入的调度器立即执行回调。
  if (done) { timers.clearTimeout(timer); timerActive = false; }
  return {
    finished,
    get cameraDone() { return cameraDone; },
    get flashDone() { return flashDone; },
    get done() { return done; },
    completeCamera() {
      if (done || cameraDone) return;
      cameraDone = true;
      if (flashDone) settle();
    },
    completeFlash() {
      if (done || flashDone) return;
      flashDone = true;
      if (cameraDone) settle();
    },
    cancel: settle,
  };
}

export type ModuleJump = ReturnType<typeof createModuleJump>;

/** 当前跳转被新跳转替换后继续等待；旧请求失效时停止应用更新。 */
export async function waitForModuleJumps(current: () => ModuleJump | null, stillCurrent: () => boolean): Promise<boolean> {
  while (stillCurrent()) {
    const jump = current();
    if (!jump || jump.done) return true;
    await jump.finished;
  }
  return false;
}
