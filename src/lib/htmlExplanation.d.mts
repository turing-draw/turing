import type { Locale } from './i18n.mjs';

export const HTML_EXPLANATION_LIMIT: number;
export const HTML_EXPLANATION_CSP: string;
export const HTML_SHELL_CSP: string;
export const HTML_MESSAGE: 'turing-html';
export const HTML_KEYS: readonly ('ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Escape')[];

export type HtmlExplanationContext = {
  theme: 'light' | 'dark';
  locale: Locale;
  reducedMotion: boolean;
};

export type HtmlFrameMessage =
  | { type: 'ready' }
  | { type: 'height'; height: number }
  | { type: 'key'; key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight' | 'Escape' }
  | { type: 'navigated' }
  | { type: 'pointer' }
  | { type: 'node'; id: string }
  | { type: 'term'; id: string };

export function explanationHtml(value: unknown): string | undefined;
export function htmlFields(value: { html?: unknown; html_en?: unknown } | null | undefined): { html?: string; html_en?: string };
export function localizedHtml(value: { html?: string; html_en?: string } | null | undefined, locale: Locale): string | undefined;
export function htmlMessage(event: MessageEvent, frameWindow: Window | null | undefined): HtmlFrameMessage | null;
export function htmlSrcDoc(html: string, context: HtmlExplanationContext): string;
