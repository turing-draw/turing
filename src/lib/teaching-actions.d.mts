import type { DemoHop, Lesson, LessonFrame } from './types';
export const TEACHING_ACTION_EVENT: 'teaching-action';
export type TeachingActionFrame = Readonly<Omit<LessonFrame, 'focus'> & {
  focus: readonly string[];
  demo: readonly Readonly<DemoHop>[];
}>;
export interface TeachingActionScope { sessionId: string; courseRevision: string; diagramId: string }
export interface TeachingActionEvent extends TeachingActionScope {
  schemaVersion: 1;
  eventId: string;
  frames: readonly TeachingActionFrame[];
}
export interface TeachingActionState {
  status: 'idle' | 'ready' | 'playing' | 'done' | 'cancelled' | 'stopped';
  pendingFrames: number;
  busy: boolean;
  current: Readonly<{ eventId: string; frameIndex: number; frameCount: number; frame: TeachingActionFrame }> | null;
  reason: string | null;
}
export type TeachingActionReceiveResult = { status: 'accepted' | 'duplicate' }
  | { status: 'rejected'; code: string; message: string };
export type TeachingActionNextResult = { status: 'played' | 'done' | 'ignored' | 'cancelled' }
  | { status: 'failed'; code: string; message?: string };
export function parseTeachingAction(raw: unknown): Readonly<TeachingActionEvent>;
export function validateTeachingFrame(frame: TeachingActionFrame, diagramLesson: Lesson): void;
export function createTeachingActionQueue(options: {
  getScope: () => TeachingActionScope | null;
  validateFrame: (frame: TeachingActionFrame, scope: Readonly<TeachingActionScope>) => void;
  playFrame: (frame: TeachingActionFrame, context: { signal: AbortSignal }) => Promise<void>;
  now?: () => number;
  onChange?: (state: Readonly<TeachingActionState>) => void;
  maxEventBytes?: number;
  maxFramesPerEvent?: number;
  maxQueuedFrames?: number;
  maxQueuedBytes?: number;
  maxSeenEvents?: number;
}): {
  receive(raw: unknown, options?: { expiresAt?: number }): TeachingActionReceiveResult;
  next(): Promise<TeachingActionNextResult>;
  cancel(reason?: string): void;
  stop(): void;
  getState(): Readonly<TeachingActionState>;
};
