import { useT } from "./i18n.tsx";
import { t, type Locale } from "./i18n.mjs";
import React, { useEffect, useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { Lesson } from './types';
import { sequenceMarkers, sequenceNumber } from './noteSequence';

type Marker = ReturnType<typeof sequenceMarkers>[number];
const directionLabel = (locale: Locale, direction: Marker['seq']['dir']) => t(locale, direction === '去程' ? 'outbound' : 'return'); // content-zh

/** Project edge markers without changing the scene or running an animation loop. */
export function SequenceLayer({ api, lesson, diagram, sceneTick }: {
  api: ExcalidrawImperativeAPI; lesson: Lesson; diagram: string; sceneTick: number;
}) {
  const { locale, t } = useT();
  const world = useRef<HTMLDivElement>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  useEffect(() => {
    let stopped = false, timer: number | undefined, signature = '';
    const geometry = () => {
      timer = undefined;
      if (stopped) return;
      const next = sequenceMarkers(lesson, diagram, api.getSceneElements());
      const key = JSON.stringify(next.map(item => [item.edge.id, item.seq, item.x, item.y]));
      if (signature !== key) { signature = key; setMarkers(next); }
    };
    const sync = () => {
      const el = world.current, root = el?.parentElement?.getBoundingClientRect();
      if (el && root) {
        const state = api.getAppState(), zoom = Number(state.zoom.value) || 1;
        el.style.transform = `translate(${state.offsetLeft - root.left + state.scrollX * zoom}px, ${state.offsetTop - root.top + state.scrollY * zoom}px) scale(${zoom})`;
      }
      if (timer === undefined) timer = window.setTimeout(geometry, 80);
    };
    const unsub = api.onChange(sync);
    sync(); geometry();
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); unsub(); };
  }, [api, lesson, diagram, sceneTick]);
  return <div className="dl-sequence-layer" aria-label={t("sequenceNumbers")}>
    <div className="dl-note-world" ref={world}>
      {markers.map(({ edge, seq, x, y }) => <span key={edge.id} className="dl-sequence-marker"
        data-edge-seq={edge.id} data-direction={seq.dir} data-x={x} data-y={y} style={{ left: x, top: y }}
        title={t("sequenceTitle", { number: sequenceNumber(seq.n), direction: directionLabel(locale, seq.dir), label: seq.label })}>{sequenceNumber(seq.n)}</span>)}
    </div>
  </div>;
}
