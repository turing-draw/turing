// 按访问域名决定页面显示哪份图解。只影响前端页面，不改变 /api/streams/* 的路由。
export const DEMO_HOST = 'demo.turing.cztcode.com';
export const VLLM_HOST = 'vllm.turing.cztcode.com';

export function pageContentForHost(hostname) {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (host === DEMO_HOST) return { kind: 'static', sessionId: 'turing-self' };
  return { kind: 'stream', streamId: 'default' };
}
