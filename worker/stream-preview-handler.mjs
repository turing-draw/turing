import { createStreamRelayRouter } from './stream-auth.mjs';
import { streamJSON } from './stream-relay-core.mjs';

// 2026-11-13 产品决定：允许任意网站用 iframe 嵌入。页面不发 X-Frame-Options，也不发 CSP frame-ancestors；
// 与 public/_headers 保持一致（scripts/test-stream-preview.mjs 检查两处）。上游若带了这两项也去掉。
export const EMBED_ANY_SITE = true;
const dropFrameAncestors = csp => csp.split(';').map(part => part.trim()).filter(part => part && !/^frame-ancestors(\s|$)/i.test(part)).join('; ');

// Separate preview application: it has no legacy course routes and no KV/static-course fallback.
export function createStreamPreviewHandler({ routeStream = createStreamRelayRouter() } = {}) {
  return async (request, env) => {
    let path;
    try { path = decodeURIComponent(new URL(request.url).pathname); }
    catch { return streamJSON({ ok: false, error: 'invalid-path' }, 400); }
    if (path === '/api' || path.startsWith('/api/')) {
      const response = await routeStream(request, env);
      return response ?? streamJSON({ ok: false, error: 'stream-api-only' }, 404);
    }
    if (path === '/_data' || path.startsWith('/_data/')) return streamJSON({ ok: false, error: 'course-assets-disabled' }, 404);
    if (!['GET', 'HEAD'].includes(request.method)) return streamJSON({ ok: false, error: 'method-not-allowed' }, 405, { allow: 'GET, HEAD' });
    if (!env.ASSETS?.fetch) return streamJSON({ ok: false, error: 'assets-not-configured' }, 503);
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'no-referrer');
    headers.delete('x-frame-options');
    const csp = headers.get('content-security-policy');
    if (csp !== null) { const rest = dropFrameAncestors(csp); if (rest) headers.set('content-security-policy', rest); else headers.delete('content-security-policy'); }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };
}
