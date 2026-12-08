export type CloudLive = { rev: string; checks: number; applied: number; lastApplyMs: number };
export function sessionRevision(data: { sessionId: string; updatedAt?: string | null } | null | undefined): string | null;
export function startCloudPolling(applySession: () => Promise<{ sessionId: string; updatedAt?: string | null } | null | undefined>, options?: {
  doc?: Document; fetchImpl?: typeof fetch; interval?: number; session?: string | null; live?: CloudLive;
  setIntervalImpl?: typeof setInterval; clearIntervalImpl?: typeof clearInterval; now?: () => number;
}): () => void;
