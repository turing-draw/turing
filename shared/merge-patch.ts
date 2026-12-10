import { isPlainRecord } from './constants.ts';

/** RFC 7396 JSON Merge Patch. Arrays are replaced atomically, never appended; null deletes keys. */
export function applyMergePatch(target: unknown, patch: unknown): unknown {
  if (!isPlainRecord(patch)) return patch;
  const next: Record<string, unknown> = isPlainRecord(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else next[key] = applyMergePatch(next[key], value);
  }
  return next;
}
