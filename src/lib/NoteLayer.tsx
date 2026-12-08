import { useT } from "./i18n.tsx";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { Lesson } from './types';
import { diagramLesson } from './lesson.mjs';
import { canvasLesson } from './noteRole';
import { buildNoteLayout, currentTakeaways, noteDisplayText, type NoteLayout } from './noteLayout';

type Props = { api: ExcalidrawImperativeAPI; lesson: Lesson; diagram: string; step: number; point: string | null; sceneTick: number };

/** 学习时在图上显示当前步骤的结论（takeaway）。笔记视图已于 2026-11-10 删除。 */
export function NoteLayer({ api, lesson, diagram, step, point, sceneTick }: Props) {
  const { locale, t } = useT();
  const world = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<NoteLayout>({ notes: [], missing: [] });
  const active = useMemo(() => new Set(currentTakeaways(lesson, diagram, step, point).map(item => item.id)), [lesson, diagram, step, point]);
  useEffect(() => {
    let stopped = false, timer: number | undefined, signature = '';
    const sub = canvasLesson(diagramLesson(lesson, diagram));
    const required = [...sub.nodes, ...sub.edges].map(item => item.id);
    const updateGeometry = () => {
      timer = undefined;
      if (stopped) return;
      const elements = api.getSceneElements();
      const ids = new Set(elements.map(element => element.id));
      if (required.some(id => !ids.has(id))) return;
      const next = elements.map(element => {
        const points = (element.type === 'arrow' || element.type === 'line') ? element.points : undefined;
        return [element.id, element.type, element.x, element.y, element.width, element.height, element.angle, points];
      });
      const key = JSON.stringify(next);
      if (key === signature) return;
      signature = key;
      setLayout(buildNoteLayout(lesson, diagram, elements, [], locale));
    };
    const sync = (_elements: readonly ExcalidrawElement[], state: ReturnType<ExcalidrawImperativeAPI['getAppState']>) => {
      const el = world.current, root = el?.parentElement?.getBoundingClientRect();
      if (el && root) {
        const zoom = Number(state.zoom.value) || 1;
        el.style.transform = `translate(${state.offsetLeft - root.left + state.scrollX * zoom}px, ${state.offsetTop - root.top + state.scrollY * zoom}px) scale(${zoom})`;
      }
      if (timer === undefined) timer = window.setTimeout(updateGeometry, 80);
    };
    const unsub = api.onChange(sync);
    sync(api.getSceneElements(), api.getAppState());
    updateGeometry();
    return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); unsub(); };
  }, [api, lesson, diagram, sceneTick, locale]);

  return <div className="dl-note-layer" aria-label={t("currentTakeaways")}>
    <div className="dl-note-world" ref={world}>
      {layout.notes.map(note => {
        if (note.kind !== 'takeaway') return null;
        const hidden = !note.owner || !active.has(note.owner);
        const style: React.CSSProperties = { left: note.x, top: note.y, width: note.width, height: note.height };
        const common = { 'data-note-kind': note.kind, 'data-note-owner': note.owner, 'data-note-step': note.step,
          'data-note-point': note.point, 'data-note-x': note.x, 'data-note-y': note.y,
          'data-note-width': note.width, 'data-note-height': note.height, 'data-direction': note.direction };
        const content = <>{note.number && <b className="dl-note-number">{note.number}</b>}<span>{noteDisplayText(note, locale)}</span></>;
        return <div {...common} key={note.key} className={`dl-note dl-note-takeaway${note.group ? ' dl-note-group' : ''}`}
          style={style} hidden={hidden}>{content}</div>;
      })}
    </div>
  </div>;
}
