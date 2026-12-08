/** UTF-8 bytes per authored document; keep invalid values out of srcdoc. */
export const HTML_EXPLANATION_LIMIT = 200 * 1024;
export function explanationHtml(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  if (new TextEncoder().encode(value).byteLength > HTML_EXPLANATION_LIMIT) {
    console.warn('[html-explanation] HTML exceeds 200 KiB; using Markdown.');
    return undefined;
  }
  return value;
}

// Preserve strings (including oversized variants) through storage so an oversized
// English document falls back to Markdown, not silently to a different language.
export function htmlFields(value) {
  return Object.fromEntries(['html', 'html_en'].filter(key => typeof value?.[key] === 'string').map(key => [key, value[key]]));
}
export function localizedHtml(value, locale) {
  return locale === 'en' && value?.html_en?.trim() ? value.html_en : value?.html;
}

export const HTML_EXPLANATION_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
export const HTML_MESSAGE = 'turing-html';
export const HTML_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape'];

/** No origin check can identify an opaque sandbox: always bind to its WindowProxy. */
export function htmlMessage(event, frameWindow) {
  if (!frameWindow || event.source !== frameWindow) return null;
  const d = event.data;
  if (!d || typeof d !== 'object' || d.channel !== HTML_MESSAGE) return null;
  if (d.type === 'ready') return { type: 'ready' };
  if (d.type === 'height' && Number.isFinite(d.height) && d.height > 0) return { type: 'height', height: Math.min(d.height, 100000) };
  if (d.type === 'key' && HTML_KEYS.includes(d.key)) return { type: 'key', key: d.key };
  if (d.type === 'navigated') return { type: 'navigated' };
  if (d.type === 'pointer') return { type: 'pointer' };
  if ((d.type === 'node' || d.type === 'term') && typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 256) return { type: d.type, id: d.id };
  return null;
}

// This bootstrap runs before authored scripts. Never interpolate authored text
// into script/attribute contexts: append it only as document markup after CSP.
function innerSrcDoc(html, context) {
  const initial = JSON.stringify(context).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><base href="about:blank"><meta http-equiv="Content-Security-Policy" content="${HTML_EXPLANATION_CSP}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">
<style>html{color-scheme:light;--turing-bg:#fff;--turing-fg:#202124;--turing-accent:#2563eb;background:var(--turing-bg);color:var(--turing-fg)}html[data-theme=dark]{color-scheme:dark;--turing-bg:#202124;--turing-fg:#eee;--turing-accent:#93c5fd}body{margin:0;padding:12px;box-sizing:border-box;display:flow-root;font:16px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}img,svg,canvas{max-width:100%}html[data-reduced-motion=true] *,html[data-reduced-motion=true] *::before,html[data-reduced-motion=true] *::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}</style>
<script>(()=>{
 // WebRTC is an egress no CSP directive (Chromium ignores webrtc 'block') or sandbox flag stops:
 // ICE/STUN goes out over UDP. Removing RTC* here only stops authored code in this document; a nested
 // srcdoc frame gets fresh globals and can still connect. Mitigation, not isolation (see the spec).
 for(const k of Object.getOwnPropertyNames(window))if(/^(webkit)?RTC/.test(k)&&!delete window[k])try{Object.defineProperty(window,k,{value:undefined});}catch{}
 const send=(type,extra={})=>parent.postMessage({channel:'turing-html',type,...extra},'*');
 const context=value=>{
   const root=document.documentElement;
   root.dataset.theme=value.theme==='dark'?'dark':'light';
   root.lang=value.locale==='en'?'en':'zh';
   root.dataset.reducedMotion=String(!!value.reducedMotion);
   window.dispatchEvent(new CustomEvent('turing-context',{detail:value}));
 };
 context(${initial});
 window.addEventListener('message',e=>{if(e.source===parent&&e.data?.channel==='turing-html'&&e.data.type==='context')context(e.data.context);});
 window.addEventListener('keydown',e=>{
   if(e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||!${JSON.stringify(HTML_KEYS)}.includes(e.key))return;
   if(e.key!=='Escape'&&e.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable=false])'))return;
   e.preventDefault();e.stopImmediatePropagation();send('key',{key:e.key});
 },true);
 // Pointer presses inside the frame never reach the host, so tell it (closes the glossary popover
 // like a press anywhere else outside it would).
 window.addEventListener('pointerdown',()=>send('pointer'),true);
 window.addEventListener('click',e=>{
   const target=e.target instanceof Element?e.target:null;
   const link=target?.closest('[data-node],[data-term]');
   // Authored links are offline controls, not iframe navigations.
   if(target?.closest('a,area'))e.preventDefault();
   if(!link)return;
   e.preventDefault();
   if(link.hasAttribute('data-node'))send('node',{id:link.getAttribute('data-node')});
   else send('term',{id:link.getAttribute('data-term')});
 },true);
 window.addEventListener('DOMContentLoaded',()=>{
   let pending=0,last=0;
   const measure=()=>{pending=0;const b=document.body;if(!b)return;const height=Math.ceil(Math.max(b.getBoundingClientRect().height,b.scrollHeight));if(height!==last){last=height;send('height',{height});}};
   const schedule=()=>{if(!pending)pending=requestAnimationFrame(measure);};
   new ResizeObserver(schedule).observe(document.body);
   new MutationObserver(schedule).observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
   window.addEventListener('resize',schedule);document.addEventListener('load',schedule,true);
   send('ready');schedule();
 },{once:true});
})();</script></head>${html}</html>`;
}

/** The shell's own policy: it only hosts the inner frame. Its frame-src governs every navigation
 * of that frame, including ones the authored script starts itself, so they are refused before any
 * request (about:srcdoc is exempt; data:/blob:/http(s) are not). The inner srcdoc inherits this policy
 * on top of its own, so anything the inner policy allows (inline script/style, data:/blob: images)
 * must be allowed here too. */
export const HTML_SHELL_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'none'; base-uri 'none'; form-action 'none'";
const js = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * Both layers start with <base href="about:blank"> ahead of their CSP (base-uri 'none' only covers
 * later elements): a srcdoc otherwise inherits the host page's URL (session/stream query) as its base
 * URL, readable through document.baseURI. Nested srcdoc frames inherit that blank base in turn.
 * Two sandboxed layers, both opaque origins with only allow-scripts:
 * - shell (trusted, ours): CSP frame-src 'none', relays turing-html messages both ways and reports a
 *   second inner load as `navigated` (defence in depth; the CSP already refuses the navigation).
 * - inner (authored HTML, after its own CSP and bridge bootstrap).
 * The authored frame cannot script the shell (cross-origin) nor navigate it (sandboxed navigation
 * only reaches itself and descendants), and the host only accepts messages whose source is the shell.
 */
export function htmlSrcDoc(html, context) {
  return `<!doctype html><html><head><meta charset="utf-8"><base href="about:blank"><meta http-equiv="Content-Security-Policy" content="${HTML_SHELL_CSP}"><meta name="referrer" content="no-referrer">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>(()=>{
 const frame=document.querySelector('iframe');let loads=0;
 frame.addEventListener('load',()=>{if(++loads>1){frame.remove();parent.postMessage({channel:'turing-html',type:'navigated'},'*');}});
 window.addEventListener('message',e=>{
   const d=e.data;if(!d||typeof d!=='object'||d.channel!=='turing-html')return;
   if(e.source===parent&&d.type==='context')frame.contentWindow?.postMessage(d,'*');
   else if(e.source===frame.contentWindow&&d.type!=='navigated')parent.postMessage(d,'*');
 });
 frame.srcdoc=${js(innerSrcDoc(html, context))};
})();</script></body></html>`;
}
