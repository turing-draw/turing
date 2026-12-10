export const DEMO_HOST: 'demo.turing.cztcode.com';
export const VLLM_HOST: 'vllm.turing.cztcode.com';

export type PageContentTarget =
  | { kind: 'static'; sessionId: 'turing-self' }
  | { kind: 'stream'; streamId: 'default' };

export function pageContentForHost(hostname: string | null | undefined): PageContentTarget;
