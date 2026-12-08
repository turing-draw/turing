export type LocalRefreshResult =
  | { status: 'applied'; revision: { sessionId: string; updatedAt?: string | null } }
  | { status: 'stale' | 'invalid' | 'retry' };
export function startLocalEvents(applySession: (isCurrent: () => boolean) => Promise<LocalRefreshResult>, options?: {
  onTeachingAction?: (raw: string) => void; onDisconnect?: () => void;
  doc?: Document; createEventSource?: (url: string) => EventSource;
  setTimeoutImpl?: typeof setTimeout; clearTimeoutImpl?: typeof clearTimeout;
}): () => void;
