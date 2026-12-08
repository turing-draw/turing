// Pure in-lesson search index and query ranking (no DOM dependency).
import { displayTitle, elementDiagrams, isOverviewPoint, lessonDiagrams, plainTitle, stepDiagram } from './lesson.mjs';

const STRIP_MD_LINK = /\[([^\]]+)\]\([^)]*\)/g;
const STRIP_MD_SYNTAX = /[*`>#]+/g;

function normalizeText(value) {
  return String(value ?? '')
    .replace(STRIP_MD_LINK, '$1')
    .replace(STRIP_MD_SYNTAX, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function firstLine(value) {
  return String(value ?? '')
    .split('\n')
    .map(line => line.trim())
    .find(Boolean) ?? '';
}

function codeList(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.map(v => String(v ?? '').trim()).filter(Boolean);
  return [];
}

/**
 * Build a flat, deterministic search index from the active lesson.
 * Re-run whenever lesson or locale changes; tie-breaking preserves original order.
 */
export function buildSearchIndex(lesson, locale = 'zh') {
  if (!lesson || !Array.isArray(lesson.steps)) return [];
  const diagrams = lessonDiagrams(lesson, locale);
  const multiDiagram = diagrams.length > 1;
  const diagramTitles = new Map(diagrams.map(d => [d.id, d.title]));
  const elemDiagramMap = elementDiagrams(lesson);
  const items = [];
  let order = 0;

  const push = item => {
    items.push({ ...item, order: order++ });
  };

  for (const step of lesson.steps) {
    const title = displayTitle(step.title) || String(step.id);
    const diagId = stepDiagram(lesson, step, undefined, elemDiagramMap);
    const subtitle = multiDiagram ? (diagramTitles.get(diagId) ?? '') : '';
    const body = normalizeText(`${subtitle} ${step.gist ?? ''} ${step.narration ?? ''}`).toLowerCase();
    push({
      id: `step:${step.id}`,
      kind: 'step',
      title,
      subtitle,
      stepId: step.id,
      pointId: null,
      diagramId: diagId,
      exactTerms: [title.toLowerCase(), String(step.id)],
      bodyText: body,
    });

    const points = (step.points ?? []).filter(point => !isOverviewPoint(point));
    for (const point of points) {
      const pTitle = plainTitle(point.title) || point.id;
      const pDiagId = stepDiagram(lesson, step, point, elemDiagramMap);
      const pSubtitle = title;
      const pBody = normalizeText(`${pSubtitle} ${point.gist ?? ''} ${point.text ?? ''} ${point.more ?? ''}`).toLowerCase();
      push({
        id: `point:${step.id}:${point.id}`,
        kind: 'point',
        title: pTitle,
        subtitle: pSubtitle,
        stepId: step.id,
        pointId: point.id,
        diagramId: pDiagId,
        exactTerms: [pTitle.toLowerCase(), point.id.toLowerCase()],
        bodyText: pBody,
      });
    }
  }

  for (const [termId, entry] of Object.entries(lesson.glossary ?? {})) {
    if (!entry || typeof entry !== 'object') continue;
    const title = plainTitle(entry.title) || termId;
    const subtitle = termId.toLowerCase() !== title.toLowerCase() ? termId : '';
    const body = normalizeText(`${subtitle} ${entry.md ?? ''}`).toLowerCase();
    push({
      id: `term:${termId}`,
      kind: 'term',
      title,
      subtitle,
      termId,
      exactTerms: [title.toLowerCase(), termId.toLowerCase()],
      bodyText: body,
    });
  }

  const pushCanvasObject = (obj, isGroup) => {
    const labelLine = firstLine(obj.label);
    const title = labelLine || obj.id;
    const diagId = elemDiagramMap.get(obj.id) ?? diagrams[0]?.id;
    const diagLabel = multiDiagram ? (diagramTitles.get(diagId) ?? '') : '';
    const idHint = labelLine && labelLine.toLowerCase() !== obj.id.toLowerCase() ? obj.id : '';
    const subtitle = [diagLabel, idHint].filter(Boolean).join(' · ');
    const codes = codeList(obj.code).map(c => c.toLowerCase());
    const fullLabel = normalizeText(obj.label ?? '');
    const body = normalizeText(`${fullLabel} ${obj.takeaway ?? ''} ${subtitle} ${codes.join(' ')}`).toLowerCase();
    push({
      id: `${isGroup ? 'group' : 'node'}:${obj.id}`,
      kind: 'node',
      title,
      subtitle,
      nodeId: obj.id,
      diagramId: diagId,
      exactTerms: [title.toLowerCase(), obj.id.toLowerCase(), ...codes].filter(Boolean),
      bodyText: body,
    });
  };

  for (const node of lesson.nodes ?? []) {
    if (node.kind === 'note') continue;
    pushCanvasObject(node, false);
  }
  for (const group of lesson.groups ?? []) {
    pushCanvasObject(group, true);
  }

  return items;
}

function scoreItem(item, fullQuery, tokens) {
  let best = 0;
  for (const term of item.exactTerms) {
    if (term === fullQuery) best = Math.max(best, 100);
    else if (term.startsWith(fullQuery)) best = Math.max(best, 70);
    else if (term.includes(fullQuery)) best = Math.max(best, 45);
  }
  if (best === 0 && item.bodyText.includes(fullQuery)) best = 20;
  if (best > 0 || tokens.length <= 1) return best;

  // Multi-token fallback: every token must appear across title/keys or body text.
  const combined = `${item.exactTerms.join(' ')} ${item.bodyText}`;
  if (!tokens.every(token => combined.includes(token))) return 0;
  const titlePool = item.exactTerms.join(' ');
  return tokens.every(token => titlePool.includes(token)) ? 35 : 15;
}

/**
 * Search an index built by buildSearchIndex.
 * Empty query returns quick-jump items (steps first, then glossary terms) up to limit.
 * Ranking: exact > prefix > title/key substring > body substring; ties preserve original order.
 */
export function searchLessonIndex(index, rawQuery, limit = 30) {
  if (!Array.isArray(index) || index.length === 0 || limit <= 0) return [];
  const fullQuery = String(rawQuery ?? '').trim().toLowerCase();
  if (!fullQuery) {
    const steps = index.filter(item => item.kind === 'step');
    const rest = index.filter(item => item.kind === 'term');
    return [...steps, ...rest].slice(0, limit);
  }
  const tokens = fullQuery.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const item of index) {
    const score = scoreItem(item, fullQuery, tokens);
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.item.order - b.item.order));
  return scored.slice(0, limit).map(entry => entry.item);
}
