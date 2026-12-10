import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { explanationHtml, htmlMessage, htmlSrcDoc, HTML_MESSAGE } from '../lib/htmlExplanation.mjs';
import { useT } from '../lib/i18n.tsx';

interface Props {
  html?: string | undefined;
  theme: 'light' | 'dark';
  title: string;
  children: ReactNode;
  onNode: (id: string) => void;
  onTerm: (id: string, anchor: HTMLElement) => void;
  /** A press inside the frame (the host never sees it): close floating UI such as the glossary. */
  onPointer: () => void;
}

/** The caller keys this by lesson/diagram/step/point; only the active selection mounts. */
export function HtmlExplanation(props: Props) {
  const html = useMemo(() => explanationHtml(props.html), [props.html]);
  return html ? <HtmlFrame {...props} html={html} key={html} /> : <>{props.children}</>;
}

function HtmlFrame({ html, theme, title, children, onNode, onTerm, onPointer }: Props & { html: string }) {
  const { locale, t } = useT();
  const frame = useRef<HTMLIFrameElement>(null);
  const callbacks = useRef({ onNode, onTerm, onPointer });
  callbacks.current = { onNode, onTerm, onPointer };
  const [height, setHeight] = useState(160);
  // Self-navigation of the authored frame is refused by the shell's CSP (see htmlSrcDoc). As defence
  // in depth, a second load of either layer means something navigated: drop it for the Markdown.
  const loads = useRef(0);
  const [navigated, setNavigated] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const context = { theme, locale, reducedMotion };
  const contextRef = useRef(context); contextRef.current = context;
  // Context changes use messages and do not restart authored animations.
  const [srcDoc] = useState(() => htmlSrcDoc(html, context));
  const sync = () => frame.current?.contentWindow?.postMessage({ channel: HTML_MESSAGE, type: 'context', context: contextRef.current }, '*');
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => setReducedMotion(query.matches);
    query.addEventListener('change', changed);
    return () => query.removeEventListener('change', changed);
  }, []);
  useEffect(sync, [theme, locale, reducedMotion]);
  useEffect(() => {
    const message = (event: MessageEvent) => {
      const el = frame.current, data = htmlMessage(event, el?.contentWindow);
      if (!el || !data) return;
      if (data.type === 'ready') sync();
      else if (data.type === 'height') setHeight(data.height);
      else if (data.type === 'node') callbacks.current.onNode(data.id);
      else if (data.type === 'term') callbacks.current.onTerm(data.id, el);
      else if (data.type === 'pointer') callbacks.current.onPointer();
      else if (data.type === 'navigated') { console.warn('[html-explanation] HTML navigated its frame; using Markdown.'); setNavigated(true); }
      else if (data.type === 'key') {
        // Dispatch at the iframe element so the existing capture handlers retain
        // their ordering (e.g. Escape closes the glossary before the card).
        el.dispatchEvent(new KeyboardEvent('keydown', { key: data.key, bubbles: true, cancelable: true }));
      }
    };
    window.addEventListener('message', message);
    return () => window.removeEventListener('message', message);
  }, []);
  if (navigated) return <>{children}</>;
  return <div className="dl-html-explanation">
    <iframe ref={frame} title={title} sandbox="allow-scripts" srcDoc={srcDoc}
      onLoad={() => {
        if (++loads.current > 1) { console.warn('[html-explanation] HTML navigated its frame; using Markdown.'); setNavigated(true); return; }
        sync();
      }}
      referrerPolicy="no-referrer" style={{ display: 'block', width: '100%', height, maxHeight: '70vh', border: 0 }} />
    {children != null && children !== false && <details className="dl-html-fallback"><summary>{t('htmlTextAlternative')}</summary>{children}</details>}
  </div>;
}
