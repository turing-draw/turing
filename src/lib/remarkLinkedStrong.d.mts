import type { Pluggable } from 'unified';

export function remarkLinkedStrong(): ReturnType<Extract<Pluggable, (...args: never[]) => unknown>> | ((tree: unknown, file: unknown) => void);
