import { useT } from "./i18n.tsx";
import type { MessageKey } from "./i18n.mjs";
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { createTeachingActionQueue, parseTeachingAction, validateTeachingFrame } from './teaching-actions.mjs';
import type { Lesson, LessonFrame, DemoHop } from './types';

export type TeachingFrame = LessonFrame & { demo: DemoHop[] };
export type TeachingScope = { sessionId: string; courseRevision: string; diagramId: string };
export type TeachingActionsHandle = { receive: (raw: string, metadata?: { expiresAt?: number }) => void; cancel: (reason: string) => void };
type Props = {
  getScope: () => TeachingScope | null;
  getDiagram: () => Lesson | null;
  playFrame: (frame: TeachingFrame, options: { signal: AbortSignal }) => Promise<void>;
  reset: (reason: string) => void;
};

const cancellationMessages: Record<string, MessageKey> = {
  expired: "teachingExpired",
  disconnected: "teachingDisconnected",
  hidden: "teachingHidden",
  'scope-changed': "teachingScopeChanged",
  'playback-failed': "teachingFailed",
};

/** Transient, manual teaching playback. It never edits the lesson or navigation. */
export const TeachingActions = forwardRef<TeachingActionsHandle, Props>(function TeachingActions(props, ref) {
  const { t } = useT();
  const latest = useRef(props); latest.current = props;
  const queue = useRef<ReturnType<typeof createTeachingActionQueue> | null>(null);
  const presented = useRef(false);
  const [state, setState] = useState<ReturnType<ReturnType<typeof createTeachingActionQueue>['getState']> | null>(null);
  const [error, setError] = useState<MessageKey | ''>('');
  useEffect(() => {
    let active = true;
    const q = createTeachingActionQueue({
      getScope: () => latest.current.getScope(),
      validateFrame: frame => {
        const lesson = latest.current.getDiagram();
        if (!lesson) throw new Error('Explainer is not ready');
        validateTeachingFrame(frame, lesson);
      },
      playFrame: (frame, options) => latest.current.playFrame({ ...frame, focus: [...frame.focus], demo: frame.demo.map(hop => ({ ...hop })) }, options),
      onChange: next => {
        if (!active) return;
        if (next.status === 'ready' || next.status === 'playing' || next.status === 'done') presented.current = true;
        if (next.status === 'cancelled' && !presented.current) return;
        setState(next);
        if (next.status === 'cancelled') latest.current.reset(next.reason ?? 'cancelled');
        if (next.reason === 'closed') presented.current = false;
      },
    });
    queue.current = q;
    const hidden = () => { const state = q.getState(); if (document.hidden && (state.current || state.pendingFrames)) q.cancel('hidden'); };
    const key = (event: KeyboardEvent) => {
      const state = q.getState();
      if (event.key === 'Escape' && (state.current || state.pendingFrames)) {
        event.preventDefault(); event.stopImmediatePropagation(); q.cancel('closed'); setError('');
      }
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('keydown', key, true);
    return () => {
      active = false; q.stop(); latest.current.reset('unmounted');
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('keydown', key, true);
      if (queue.current === q) queue.current = null;
    };
  }, []);
  useImperativeHandle(ref, () => ({
    receive(raw, metadata) {
      try {
        const event = parseTeachingAction(raw), scope = latest.current.getScope();
        // The local event stream is shared. Other courses/diagrams must not interrupt this reader.
        if (scope && (event.sessionId !== scope.sessionId || event.diagramId !== scope.diagramId)) return;
      } catch { /* Queue supplies one safe validation error below. */ }
      const result = queue.current?.receive(raw, metadata);
      if (result?.status === 'rejected') setError("teachingRejected");
      else if (result?.status === 'accepted') setError('');
    },
    cancel(reason) {
      const q = queue.current, snapshot = q?.getState();
      if (snapshot?.current || snapshot?.pendingFrames) q?.cancel(reason);
    },
  }), []);

  const visible = state && state.status !== 'idle' && state.status !== 'stopped' && state.reason !== 'closed';
  if (!visible && !error) return null;
  const current = state?.current;
  const close = () => { queue.current?.cancel('closed'); setError(''); };
  return <section className="dl-teaching" aria-label={t("liveExplanation")} data-status={state?.status}>
    <header><strong>{t("liveExplanation")}</strong><button type="button" onClick={close} aria-label={t("closeLiveExplanation")}>{t("close")}</button></header>
    {error && <p role="alert">{t(error)}</p>}
    {state?.status === 'cancelled' ? <p role="status">{t(cancellationMessages[state.reason ?? ''] ?? 'teachingStopped')}</p> : <>
      {current ? <div className="dl-teaching-body">
        <h3>{current.frame.title}</h3>
        <ReactMarkdown components={{ img: () => null, a: ({ children }) => <span>{children}</span> }}>{current.frame.text}</ReactMarkdown>
      </div> : <p>{t("teachingReady")}</p>}
      <footer>
        <span aria-live="polite">{current ? `${current.frameIndex + 1} / ${current.frameCount}` : t("queuedSteps", { count: state?.pendingFrames ?? 0 })}{state?.status === 'done' ? t("teachingDone") : ''}</span>
        <button type="button" disabled={!state || state.busy || !state.pendingFrames}
          onClick={() => { void queue.current?.next(); }}>{state?.busy ? t("playing") : current ? t("nextStep") : t("start")}</button>
      </footer>
    </>}
  </section>;
});
