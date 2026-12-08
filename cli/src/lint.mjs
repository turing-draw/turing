import {
  checkNoteText,
  elementDiagrams,
  lessonDiagrams,
  parseNodeLinks,
  stepDiagram,
} from '../../src/lib/lesson.mjs';

const WRAP_W = 360;
const BREAK_AFTER = new Set([' ', '，', '。', '、', '；', '：', ',', ';', ':', '/', '.', '_', '）', ')', '→', '-', '=']);
const charW = (ch, size) => (ch.charCodeAt(0) > 255 ? size : size * 0.6);
const textW = (text, size = 16) =>
  Math.max(0, ...String(text ?? '').split('\n').map(line => Array.from(line).reduce((w, ch) => w + charW(ch, size), 0)));

function wrapLabel(text, maxW = WRAP_W, size = 20) {
  const out = [];
  for (const raw of String(text ?? '').split('\n')) {
    let line = Array.from(raw);
    while (line.length) {
      let w = 0, i = 0, lastBreak = -1;
      for (; i < line.length; i++) {
        const cw = charW(line[i], size);
        if (w + cw > maxW && i > 0) break;
        w += cw;
        const cjk = line[i].charCodeAt(0) > 255;
        const nextCjk = (line[i + 1] || '').charCodeAt(0) > 255;
        if (BREAK_AFTER.has(line[i]) || cjk || nextCjk) lastBreak = i;
      }
      if (i >= line.length) { out.push(line.join('')); break; }
      const cut = lastBreak >= Math.floor(i * 0.4) ? lastBreak + 1 : i;
      out.push(line.slice(0, cut).join('').replace(/\s+$/, ''));
      line = line.slice(cut);
      while (line[0] === ' ') line = line.slice(1);
    }
  }
  return out.join('\n');
}

function estimateNodeWidth(node) {
  const wrapped = wrapLabel(node.label, WRAP_W, 20);
  const tw = textW(wrapped, 20);
  if (node.shape === 'diamond') return Math.max(200, Math.ceil(tw * 1.75 + 40));
  if (node.shape === 'ellipse') return Math.max(180, Math.ceil(tw * 1.42 + 30));
  return Math.max(160, Math.ceil(tw + 44));
}

function noteRole(node) {
  if (node?.kind !== 'note') return 'note';
  if (node.role === 'legend' || node.role === 'scope' || node.role === 'note') return node.role;
  const first = String(node.label ?? '').split(/\r\n|\n|\r/, 1)[0];
  if (first === '图例') return 'legend';
  if (first.endsWith('范围')) return 'scope';
  return 'note';
}

function stepNumberOf(rawStep, rawIdx) {
  const n = Number(rawStep?.id ?? rawIdx + 1);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/**
 * Computes high-signal, low-false-positive authoring quality diagnostics by comparing
 * raw input against the normalized lesson and each diagram's actual canvas projection.
 *
 * `severity: 'strict'` marks cases where author intent or content is definitely dropped/ignored;
 * `severity: 'advisory'` marks readability and layout hints worth checking visually.
 */
export function lintLessonQuality(rawLesson, normalizedLesson) {
  const warnings = [];
  const add = warning => warnings.push(warning);

  const diagrams = lessonDiagrams(normalizedLesson);
  const diagramIds = new Set(diagrams.map(d => d.id));
  const defaultDiagramId = diagrams[0].id;
  const elemDiagram = elementDiagrams(normalizedLesson);

  const nodeById = new Map((normalizedLesson.nodes ?? []).map(n => [n.id, n]));
  const edgeById = new Map((normalizedLesson.edges ?? []).map(e => [e.id, e]));
  const groupById = new Map((normalizedLesson.groups ?? []).map(g => [g.id, g]));
  const allElementIds = new Set([...nodeById.keys(), ...edgeById.keys(), ...groupById.keys()]);

  // Off-canvas projection matching src/lib/noteRole.ts canvasLesson().
  const offCanvasNodes = new Set(
    (normalizedLesson.nodes ?? [])
      .filter(n => n.kind === 'note' && noteRole(n) !== 'note')
      .map(n => n.id),
  );
  const offCanvasEdges = new Set(
    (normalizedLesson.edges ?? [])
      .filter(e => offCanvasNodes.has(e.from) || offCanvasNodes.has(e.to))
      .map(e => e.id),
  );

  // Group parent map + recursive visual node expansion.
  const directParents = new Map();
  for (const g of normalizedLesson.groups ?? []) {
    for (const childId of g.children ?? []) {
      const list = directParents.get(childId) ?? [];
      list.push(g.id);
      directParents.set(childId, list);
    }
  }
  const expandGroupNodes = (groupId, seen = new Set()) => {
    const out = new Set();
    if (seen.has(groupId)) return out;
    seen.add(groupId);
    const g = groupById.get(groupId);
    if (!g) return out;
    for (const cid of g.children ?? []) {
      if (nodeById.has(cid) && !offCanvasNodes.has(cid)) out.add(cid);
      else if (groupById.has(cid)) {
        for (const sub of expandGroupNodes(cid, seen)) out.add(sub);
      }
    }
    return out;
  };
  // Groups whose recursive descendants contain zero visual nodes never render a box on canvas.
  const emptyVisualGroups = new Set(
    (normalizedLesson.groups ?? [])
      .filter(g => expandGroupNodes(g.id).size === 0)
      .map(g => g.id),
  );
  const isVisualElement = id => !offCanvasNodes.has(id) && !offCanvasEdges.has(id) && !emptyVisualGroups.has(id);

  // Visual node counts per diagram.
  const visualNodesByDiagram = new Map(diagrams.map(d => [d.id, new Set()]));
  for (const n of normalizedLesson.nodes ?? []) {
    if (offCanvasNodes.has(n.id)) continue;
    const dg = elemDiagram.get(n.id) ?? defaultDiagramId;
    visualNodesByDiagram.get(dg)?.add(n.id);
  }

  // 1. Detect silent content/intent loss during normalization (strict).
  const checkRawDiagram = (rawItem, path) => {
    if (typeof rawItem?.diagram === 'string' && rawItem.diagram.trim() && !diagramIds.has(rawItem.diagram)) {
      add({
        code: 'input-normalized',
        severity: 'strict',
        path: `${path}.diagram`,
        ids: [rawItem.diagram],
        message: `Explicit diagram "${rawItem.diagram}" does not exist and fell back to "${defaultDiagramId}".`,
        fix: `Declare "${rawItem.diagram}" in lesson.diagrams[] or use one of: ${[...diagramIds].join(', ')}.`,
      });
    }
  };

  const checkRawTakeaway = (rawItem, normItem, path) => {
    if (rawItem?.takeaway === undefined || rawItem?.takeaway === null || rawItem?.takeaway === '') return;
    if (normItem && normItem.takeaway !== undefined) return;
    let reason = 'must be a single-line string of <=12 Unicode characters';
    try { checkNoteText(rawItem.takeaway, 12, 'takeaway'); } catch (cause) { reason = cause?.message || reason; }
    const len = typeof rawItem.takeaway === 'string' ? Array.from(rawItem.takeaway.trim()).length : 0;
    add({
      code: 'input-normalized',
      severity: 'strict',
      path: `${path}.takeaway`,
      ids: [rawItem.id ?? path],
      count: { chars: len, limit: 12 },
      message: `Takeaway on "${rawItem.id ?? path}" was silently dropped by normalization (${reason}; got ${len} chars).`,
      fix: 'Shorten takeaway to <=12 single-line characters (e.g. "Offline OK" / "离线可读") or remove it and state the point in the card.',
    });
  };

  const checkRawModuleRef = (rawItem, normItem, path) => {
    if (typeof rawItem?.module !== 'string' || !rawItem.module.trim()) return;
    if (normItem && normItem.module !== undefined) return;
    add({
      code: 'input-normalized',
      severity: 'strict',
      path: `${path}.module`,
      ids: [rawItem.id ?? path, rawItem.module],
      message: `Explicit module reference "${rawItem.module}" on "${rawItem.id ?? path}" was silently dropped (must reference an existing module-diagram node/group).`,
      fix: 'Point module to an existing ID in a module diagram, or remove the invalid module field.',
    });
  };

  const checkRawFocus = (rawFocus, path) => {
    if (!Array.isArray(rawFocus)) return;
    const dropped = [...new Set(rawFocus.filter(id => typeof id === 'string' && !allElementIds.has(id)))];
    if (dropped.length) {
      add({
        code: 'input-normalized',
        severity: 'strict',
        path: `${path}.focus`,
        ids: dropped,
        message: `Unknown focus ID(s) were silently dropped: ${dropped.join(', ')}.`,
        fix: 'Remove typos or declare the referenced node/group/edge IDs.',
      });
    }
  };

  (rawLesson?.nodes ?? []).forEach((n, i) => {
    const norm = nodeById.get(n?.id);
    checkRawDiagram(n, `nodes[${i}]`);
    checkRawTakeaway(n, norm, `nodes[${i}]`);
    checkRawModuleRef(n, norm, `nodes[${i}]`);
  });
  (rawLesson?.groups ?? []).forEach((g, i) => {
    const norm = groupById.get(g?.id);
    checkRawDiagram(g, `groups[${i}]`);
    checkRawTakeaway(g, norm, `groups[${i}]`);
    checkRawModuleRef(g, norm, `groups[${i}]`);
  });
  (rawLesson?.edges ?? []).forEach((e, i) => {
    const norm = edgeById.get(e?.id);
    checkRawDiagram(e, `edges[${i}]`);
    checkRawTakeaway(e, norm, `edges[${i}]`);
    if (norm && Number.isInteger(e?.step) && e.step < norm.step) {
      add({
        code: 'input-normalized',
        severity: 'advisory',
        path: `edges[${i}].step`,
        ids: [norm.id],
        message: `Edge "${norm.id}" step ${e.step} was earlier than its endpoints and was raised to ${norm.step}.`,
        fix: `Set edge "${norm.id}" step to at least ${norm.step} (or set same-diagram elements to step 1).`,
      });
    }
  });

  // 2. multiple-group-parents: ELK only honors the first direct parent group.
  for (const [childId, parents] of directParents.entries()) {
    if (parents.length > 1) {
      add({
        code: 'multiple-group-parents',
        severity: 'strict',
        path: 'groups',
        ids: [childId, ...parents],
        message: `Element "${childId}" appears in multiple parent groups (${parents.join(', ')}); ELK only uses "${parents[0]}".`,
        fix: `Keep "${childId}" inside exactly one direct parent group.`,
      });
    }
  }

  // 3. band-ignored: band only works on top-level groups when rootDirection is down.
  const rootDown = normalizedLesson.rootDirection !== 'right';
  (normalizedLesson.groups ?? []).forEach((g, i) => {
    if (!Number.isInteger(g.band)) return;
    const isNested = (directParents.get(g.id)?.length ?? 0) > 0;
    if (isNested) {
      add({
        code: 'band-ignored',
        severity: 'advisory',
        path: `groups[${i}].band`,
        ids: [g.id],
        message: `Nested group "${g.id}" sets band=${g.band}, which ELK ignores (band applies only to top-level groups).`,
        fix: 'Remove band from nested groups or control inner order via group.children[] order and group.direction.',
      });
    } else if (!rootDown) {
      add({
        code: 'band-ignored',
        severity: 'advisory',
        path: `groups[${i}].band`,
        ids: [g.id],
        message: `Top-level group "${g.id}" sets band=${g.band}, which is ignored when rootDirection is "right".`,
        fix: 'Switch rootDirection to "down" (recommended) or remove band.',
      });
    }
  });

  // 4. Multi-diagram Tab title / short validation.
  const rawDiagrams = Array.isArray(rawLesson?.diagrams) ? rawLesson.diagrams : [];
  if (diagrams.length > 1) {
    rawDiagrams.forEach((rd, di) => {
      const title = String(rd?.title ?? '');
      // Desktop DiagramTabs renders d.title and truncates around ~14 CJK / ~24 ASCII chars.
      if (textW(title, 14) > 210) {
        add({
          code: 'tab-title-long',
          severity: 'advisory',
          path: `diagrams[${di}].title`,
          ids: [rd?.id ?? String(di)],
          message: `Diagram "${rd?.id}" title "${title}" is wide for the desktop tab bar and may truncate with "...".`,
          fix: 'Keep desktop diagram titles concise (4–8 CJK chars or 1–3 English words) and set a distinct short label.',
        });
      }
      if (rd?.short !== undefined && typeof rd.short !== 'string') {
        add({
          code: 'tab-title-long',
          severity: 'strict',
          path: `diagrams[${di}].short`,
          ids: [rd?.id ?? String(di)],
          message: `Diagram "${rd?.id}" short label must be a non-empty string (got ${typeof rd.short}).`,
          fix: 'Set diagrams[].short to a concise string (e.g. "Module" / "Flow") or remove it.',
        });
      } else if (typeof rd?.short === 'string' && !rd.short.trim()) {
        add({
          code: 'tab-title-long',
          severity: 'advisory',
          path: `diagrams[${di}].short`,
          ids: [rd?.id ?? String(di)],
          message: `Diagram "${rd?.id}" sets a blank short label.`,
          fix: 'Provide a concise distinct short label or omit the field.',
        });
      }
    });
  }

  // 5. band-row-wide: detect crowded horizontal band rows across sibling LR top-level groups.
  if (normalizedLesson.layout !== 'sequence' && rootDown) {
    const diagramById = new Map(diagrams.map(d => [d.id, d]));
    for (const dg of diagrams) {
      const dgGroups = (normalizedLesson.groups ?? []).filter(
        g => (elemDiagram.get(g.id) ?? defaultDiagramId) === dg.id && (directParents.get(g.id)?.length ?? 0) === 0 && !emptyVisualGroups.has(g.id),
      );
      if (!dgGroups.length) continue;
      const byBand = new Map();
      dgGroups.forEach((g, idx) => {
        const band = Number.isInteger(g.band) ? g.band : idx;
        const list = byBand.get(band) ?? [];
        list.push(g);
        byBand.set(band, list);
      });
      const dgDir = diagramById.get(dg.id)?.direction ?? normalizedLesson.direction ?? 'TB';
      for (const [band, rowGroups] of byBand.entries()) {
        let lrNodeCount = 0;
        let estRowWidth = 0;
        const lrGroupIds = [];
        for (const g of rowGroups) {
          const effDir = g.direction ?? dgDir;
          const members = [...expandGroupNodes(g.id)].map(id => nodeById.get(id)).filter(Boolean);
          if (effDir === 'LR' || effDir === 'RL') {
            lrGroupIds.push(g.id);
            lrNodeCount += members.length;
            const sumW = members.reduce((sum, n) => sum + estimateNodeWidth(n), 0) + Math.max(0, members.length - 1) * 40 + 48;
            estRowWidth += sumW;
          } else {
            const maxW = members.reduce((m, n) => Math.max(m, estimateNodeWidth(n)), 180) + 48;
            estRowWidth += maxW;
          }
        }
        estRowWidth += Math.max(0, rowGroups.length - 1) * 40;
        if ((lrGroupIds.length > 0 && lrNodeCount >= 5) || (lrGroupIds.length > 0 && estRowWidth > 1750)) {
          add({
            code: 'band-row-wide',
            severity: 'advisory',
            path: `diagrams(${dg.id}).band(${band})`,
            ids: lrGroupIds,
            count: { groups: rowGroups.length, lrNodes: lrNodeCount, estWidth: estRowWidth },
            message: `Diagram "${dg.id}" band ${band} places ${lrNodeCount} LR node(s) across ${rowGroups.length} group(s) (est. width ~${estRowWidth}px), which can clip edges on 1440px viewports.`,
            fix: 'Aim for <=3 short nodes across an entire band row: shorten labels, switch one sibling group to TB, or split into another band/diagram.',
          });
        }
      }
    }
  }

  // 6. Step, sub-point, and frame checks: match raw steps/points by ID (not array index).
  const rawSteps = Array.isArray(rawLesson?.steps) ? rawLesson.steps : [];
  const rawStepById = new Map();
  rawSteps.forEach((rs, rawIdx) => {
    const sid = stepNumberOf(rs, rawIdx);
    const rawPath = `steps[${rawIdx}]`;
    if (rawStepById.has(sid)) {
      add({
        code: 'input-normalized',
        severity: 'strict',
        path: rawPath,
        ids: [String(sid)],
        message: `Duplicate effective step id ${sid} at ${rawPath} was dropped during normalization.`,
        fix: 'Assign unique positive integer step IDs (1, 2, 3, ...).',
      });
    } else {
      rawStepById.set(sid, { raw: rs, rawPath });
    }
  });

  let totalNodeLinks = 0;
  let hasNonEmptyProse = false;

  const checkFocusTargets = ({ focus, path, diagramId }) => {
    const uniq = [...new Set(focus)];
    if (!uniq.length) return { uniq, onCanvas: [] };
    const offTargets = uniq.filter(id => !isVisualElement(id) || (elemDiagram.get(id) ?? defaultDiagramId) !== diagramId);
    const onCanvas = uniq.filter(id => isVisualElement(id) && (elemDiagram.get(id) ?? defaultDiagramId) === diagramId);
    if (offTargets.length === uniq.length) {
      add({
        code: 'target-off-canvas',
        severity: 'strict',
        path: `${path}.focus`,
        ids: offTargets,
        message: `None of the focus targets (${offTargets.join(', ')}) exist on active diagram "${diagramId}".`,
        fix: `Set explicit diagram on ${path} to match its focus targets, or reference visual elements in "${diagramId}".`,
      });
    } else if (offTargets.length > 0) {
      const onlySameDiagramOffNotes = offTargets.every(
        id => (offCanvasNodes.has(id) || offCanvasEdges.has(id)) && (elemDiagram.get(id) ?? defaultDiagramId) === diagramId,
      );
      add({
        code: 'target-off-canvas',
        severity: onlySameDiagramOffNotes ? 'advisory' : 'strict',
        path: `${path}.focus`,
        ids: offTargets,
        message: `Focus target(s) (${offTargets.join(', ')}) are off-canvas, empty, or on another diagram (active: "${diagramId}") and will be ignored.`,
        fix: `Remove off-canvas/cross-diagram IDs from ${path}.focus or bind the selection to the right diagram.`,
      });
    }
    return { uniq, onCanvas };
  };

  const checkFocusWidth = ({ focus, path, diagramId, label }) => {
    const uniq = [...new Set(focus)];
    const directSubjects = uniq.filter(id => (nodeById.has(id) || groupById.has(id)) && isVisualElement(id) && (elemDiagram.get(id) ?? defaultDiagramId) === diagramId);
    const expandedNodes = new Set();
    let largestGroup = null;
    let largestGroupSize = 0;
    for (const id of uniq) {
      if (!isVisualElement(id) || (elemDiagram.get(id) ?? defaultDiagramId) !== diagramId) continue;
      if (nodeById.has(id)) expandedNodes.add(id);
      else if (groupById.has(id)) {
        const members = expandGroupNodes(id);
        if (members.size > largestGroupSize) { largestGroup = id; largestGroupSize = members.size; }
        for (const m of members) expandedNodes.add(m);
      } else if (edgeById.has(id)) {
        const e = edgeById.get(id);
        if (!offCanvasNodes.has(e.from)) expandedNodes.add(e.from);
        if (!offCanvasNodes.has(e.to)) expandedNodes.add(e.to);
      }
    }
    const totalInDiagram = visualNodesByDiagram.get(diagramId)?.size ?? 0;
    const coverage = totalInDiagram > 0 ? expandedNodes.size / totalInDiagram : 0;
    if (directSubjects.length > 6 || expandedNodes.size > 9 || (totalInDiagram >= 6 && coverage >= 0.8)) {
      const groupHint = largestGroup ? ` (largest group "${largestGroup}" expands to ${largestGroupSize} nodes)` : '';
      add({
        code: 'local-focus-wide',
        severity: 'advisory',
        path: `${path}.focus`,
        ids: directSubjects.slice(0, 8),
        count: { direct: directSubjects.length, expanded: expandedNodes.size, diagramNodes: totalInDiagram },
        message: `${label} focuses ${directSubjects.length} direct subjects / ${expandedNodes.size} expanded nodes (estimated ~${Math.round(coverage * 100)}% of visual nodes in "${diagramId}")${groupHint}.`,
        fix: 'Focus 2–5 direct nodes for this beat, split into smaller sub-points, or narrow frames[] to 1–2 adjacent handoffs. Wide focus may zoom out or suppress emphasis.',
      });
    }
  };

  const checkProseLinks = ({ proseFields, path, diagramId }) => {
    const offLinks = [];
    for (const md of proseFields) {
      if (typeof md === 'string' && md.trim()) hasNonEmptyProse = true;
      if (!md) continue;
      for (const link of parseNodeLinks(md)) {
        const targets = link.ids.filter(id => allElementIds.has(id));
        if (!targets.length) continue;
        totalNodeLinks++;
        const anyOnDiagram = targets.some(id => isVisualElement(id) && (elemDiagram.get(id) ?? defaultDiagramId) === diagramId);
        if (!anyOnDiagram) offLinks.push(...targets);
      }
    }
    if (offLinks.length) {
      const uniq = [...new Set(offLinks)];
      add({
        code: 'target-off-canvas',
        severity: 'advisory',
        path,
        ids: uniq,
        message: `Markdown node: link(s) (${uniq.join(', ')}) do not belong to active diagram "${diagramId}" (or are non-visual) and will render as plain text.`,
        fix: `Point node: links to visual elements in "${diagramId}", or bind this step/point to the target diagram.`,
      });
    }
  };

  (normalizedLesson.steps ?? []).forEach((step, si) => {
    const rawEntry = rawStepById.get(step.id);
    const rawStep = rawEntry?.raw;
    const stepPath = rawEntry?.rawPath ?? `steps[${si}]`;
    checkRawDiagram(rawStep, stepPath);
    checkRawFocus(rawStep?.focus, stepPath);

    // Detect truncated or duplicate points in raw step.
    const rawPoints = Array.isArray(rawStep?.points) ? rawStep.points : [];
    if (rawPoints.length > 30) {
      add({
        code: 'input-normalized',
        severity: 'strict',
        path: `${stepPath}.points`,
        ids: [String(step.id)],
        count: { raw: rawPoints.length, limit: 30 },
        message: `Step ${step.id} had ${rawPoints.length} points; normalization silently truncated it to 30.`,
        fix: 'Keep <=30 sub-points per step or split into multiple steps.',
      });
    }
    const rawPointById = new Map();
    rawPoints.forEach((rp, rpi) => {
      const pid = typeof rp?.id === 'string' ? rp.id.trim() : '';
      const pPath = `${stepPath}.points[${rpi}]`;
      if (pid) {
        if (rawPointById.has(pid)) {
          add({
            code: 'input-normalized',
            severity: 'strict',
            path: pPath,
            ids: [pid],
            message: `Duplicate point id "${pid}" in step ${step.id} at ${pPath} was dropped.`,
            fix: 'Give each sub-point in a step a unique id.',
          });
        } else {
          rawPointById.set(pid, { raw: rp, rawPath: pPath });
        }
      }
    });

    const sDiagram = stepDiagram(normalizedLesson, step, undefined, elemDiagram);
    const stepFocus = Array.isArray(step.focus) ? step.focus : [];
    checkFocusTargets({ focus: stepFocus, path: stepPath, diagramId: sDiagram });
    if (Array.isArray(step.demo)) {
      const badHops = step.demo.map(h => h.edge).filter(eid => !isVisualElement(eid) || (elemDiagram.get(eid) ?? defaultDiagramId) !== sDiagram);
      if (badHops.length) {
        add({
          code: 'target-off-canvas',
          severity: 'strict',
          path: `${stepPath}.demo`,
          ids: badHops,
          message: `Demo hop edge(s) (${badHops.join(', ')}) are off-canvas or belong to another diagram (active: "${sDiagram}").`,
          fix: `Reference only visual edges belonging to diagram "${sDiagram}".`,
        });
      }
    }
    checkProseLinks({
      proseFields: [step.narration, step.analysis, ...(Array.isArray(step.frames) ? step.frames.map(f => f.text) : [])],
      path: stepPath,
      diagramId: sDiagram,
    });
    if (Array.isArray(step.frames) && step.frames.length) {
      step.frames.forEach((frame, fi) => {
        checkFocusWidth({ focus: frame.focus ?? [], path: `${stepPath}.frames[${fi}]`, diagramId: sDiagram, label: `Step frame "${frame.id}"` });
      });
    } else if (step.kind === 'detail' && !(step.points?.length) && stepFocus.length) {
      checkFocusWidth({ focus: stepFocus, path: stepPath, diagramId: sDiagram, label: `Unsplit detail step ${step.id}` });
    }

    (step.points ?? []).forEach((point, pi) => {
      const rpEntry = rawPointById.get(point.id);
      const rawPoint = rpEntry?.raw;
      const pointPath = rpEntry?.rawPath ?? `${stepPath}.points[${pi}]`;
      checkRawDiagram(rawPoint, pointPath);
      checkRawFocus(rawPoint?.focus, pointPath);

      const pDiagram = stepDiagram(normalizedLesson, step, point, elemDiagram);
      const pointFocus = Array.isArray(point.focus) ? point.focus : [];
      checkFocusTargets({ focus: pointFocus, path: pointPath, diagramId: pDiagram });
      if (Array.isArray(point.demo)) {
        const badHops = point.demo.map(h => h.edge).filter(eid => !isVisualElement(eid) || (elemDiagram.get(eid) ?? defaultDiagramId) !== pDiagram);
        if (badHops.length) {
          add({
            code: 'target-off-canvas',
            severity: 'strict',
            path: `${pointPath}.demo`,
            ids: badHops,
            message: `Demo hop edge(s) (${badHops.join(', ')}) are off-canvas or belong to another diagram (active: "${pDiagram}").`,
            fix: `Reference only visual edges belonging to diagram "${pDiagram}".`,
          });
        }
      }
      checkProseLinks({
        proseFields: [point.text, point.more, ...(Array.isArray(point.frames) ? point.frames.map(f => f.text) : [])],
        path: pointPath,
        diagramId: pDiagram,
      });

      const isOverview = point.role === 'overview';
      if (Array.isArray(point.frames) && point.frames.length) {
        point.frames.forEach((frame, fi) => {
          checkFocusWidth({ focus: frame.focus ?? [], path: `${pointPath}.frames[${fi}]`, diagramId: pDiagram, label: `Frame "${frame.id}"` });
        });
      } else if (!isOverview && pointFocus.length) {
        checkFocusWidth({ focus: pointFocus, path: pointPath, diagramId: pDiagram, label: 'Sub-point' });
      }
    });
  });

  // 7. no-node-links: warn once on multi-step lessons with prose that bind zero canvas links.
  const totalVisualNodes = [...visualNodesByDiagram.values()].reduce((s, set) => s + set.size, 0);
  if ((normalizedLesson.steps?.length ?? 0) >= 2 && totalVisualNodes >= 4 && hasNonEmptyProse && totalNodeLinks === 0) {
    const sampleNode = (normalizedLesson.nodes ?? []).find(n => !offCanvasNodes.has(n.id));
    add({
      code: 'no-node-links',
      severity: 'advisory',
      path: 'steps',
      ids: sampleNode ? [sampleNode.id] : [],
      message: 'Multi-step lesson contains zero [Label](node:<id>) links binding prose to canvas objects.',
      fix: sampleNode
        ? `Link key handoffs in narration/text to canvas objects (e.g. [${sampleNode.label.split('\n')[0]}](node:${sampleNode.id})).`
        : 'Add [Label](node:<id>) links in narration/text for key handoffs.',
    });
  }

  // 8. label-heavy: summarize oversized node/edge labels using renderer metrics.
  const heavyNodes = [];
  for (const n of normalizedLesson.nodes ?? []) {
    if (offCanvasNodes.has(n.id)) continue;
    const lines = wrapLabel(n.label, WRAP_W, 20).split('\n').length;
    if (lines >= 5) heavyNodes.push({ id: n.id, lines });
  }
  if (heavyNodes.length) {
    heavyNodes.sort((a, b) => b.lines - a.lines);
    const top = heavyNodes.slice(0, 5);
    add({
      code: 'label-heavy',
      severity: 'advisory',
      path: 'nodes',
      ids: top.map(x => x.id),
      count: { heavyNodes: heavyNodes.length, maxLines: top[0].lines },
      message: `${heavyNodes.length} node label(s) wrap to >=5 lines (heaviest: ${top.map(x => `${x.id}=${x.lines}L`).join(', ')}).`,
      fix: 'Keep node labels to 1–2 short lines (~<=12 CJK or <=20 ASCII chars/line) and move prose into cards.',
    });
  }

  const heavyEdges = [];
  for (const e of normalizedLesson.edges ?? []) {
    if (offCanvasEdges.has(e.id) || !e.label) continue;
    const width = Math.ceil(textW(e.label, 16)) + 8;
    if (width > WRAP_W) heavyEdges.push({ id: e.id, width });
  }
  if (heavyEdges.length) {
    heavyEdges.sort((a, b) => b.width - a.width);
    const top = heavyEdges.slice(0, 5);
    add({
      code: 'label-heavy',
      severity: 'advisory',
      path: 'edges',
      ids: top.map(x => x.id),
      count: { heavyEdges: heavyEdges.length, maxWidth: top[0].width },
      message: `${heavyEdges.length} edge label(s) exceed ${WRAP_W}px estimated width (widest: ${top.map(x => `${x.id}=${x.width}px`).join(', ')}).`,
      fix: 'Shorten edge labels to the payload or action name and explain conditions in the card.',
    });
  }

  return warnings;
}
