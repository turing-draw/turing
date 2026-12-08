import { useT } from "./i18n.tsx";
import React from "react";
import { compactDiagramLabels } from "./lesson.mjs";
import type { LessonDiagram } from "./types";

export const DiagramTabs = React.forwardRef<HTMLDivElement, {
  diagrams: readonly LessonDiagram[]; diagram: string; narrow: boolean; onSelect: (id: string) => void;
}>(function DiagramTabs({ diagrams, diagram, narrow, onSelect }, ref) {
  const { locale, t } = useT();
  const shortLabels = compactDiagramLabels(diagrams, locale);
  const useSelect = narrow && diagrams.length > 4;
  const wide = diagrams.length > 2 || shortLabels.some(label => Array.from(label).length > 4);
  const selected = diagrams.find(d => d.id === diagram);
  return <div ref={ref} className={`dl-diagram-tabs${wide ? " dl-diagram-tabs-wide" : ""}`} role={useSelect ? undefined : "tablist"}
    aria-label={useSelect ? undefined : t("diagrams")} title={useSelect ? undefined : t("diagramShortcuts")}>
    {useSelect ? <select className="dl-diagram-select" value={diagram}
      aria-label={t("selectedDiagram", { title: selected?.title ?? "" })} title={selected?.title} onChange={e => onSelect(e.target.value)}>
      {diagrams.map(d => <option key={d.id} value={d.id} title={d.title}>{d.title}</option>)}
    </select> : diagrams.map((d, index) => <button key={d.id} type="button" className={`dl-diagram-tab${d.id === diagram ? " on" : ""}`} role="tab" aria-selected={d.id === diagram} aria-label={d.title} data-diagram={d.id} title={d.title}
      onClick={e => { onSelect(d.id); if (e.detail > 0) e.currentTarget.blur(); }}>
      <span className="dl-diagram-tab-full">{d.title}</span><span className="dl-diagram-tab-short" aria-hidden>{shortLabels[index]}</span></button>)}
  </div>;
});
