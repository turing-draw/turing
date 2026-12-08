import { createRequire } from 'node:module';
import stylelint from 'stylelint';

// Use stylelint's bundled parsers instead of concatenating selector text.
const fromStylelint = createRequire(createRequire(import.meta.url).resolve('stylelint'));
const selectorParser = fromStylelint('postcss-selector-parser');
const { flattenNestedSelector } = fromStylelint('@csstools/selector-resolve-nested');

export const ruleName = 'turing/no-animation-filter';
export const message = '动画层禁止 CSS filter；改用 flowMotion.ts 的 ink / darkCanvasInk 等预计算夜间颜色（呼吸灯参考 breathe.ts）。';
const animNames = new Set(['dl-edge-flow', 'dl-edge-flow-dash', 'dl-edge-flow-hit', 'dl-motion-layer', 'dl-breathe', 'dl-breathe-core']);
const conditionalAt = /^(?:media|supports|container|layer|scope)$/i;
const isWhere = name => { const n = (name || '').toLowerCase(); return n === ':is' || n === ':where' || n === '::is' || n === '::where'; };

// Known misses, accepted: selectors the parser cannot read; heavily obfuscated
// :is/:where nesting that this walk does not reconstruct; dynamic or generated CSS.
// This rule is a guardrail, not a security boundary.

const parseRoot = selector => {
  try { return selectorParser().astSync(selector); }
  catch { return null; }
};

const compoundsOf = selector => {
  const parts = [];
  let nodes = [], combinator = '';
  for (const node of selector.nodes ?? []) {
    if (node.type === 'combinator') {
      if (nodes.length) parts.push({ nodes, combinator });
      nodes = [];
      combinator = node.value.trim() || ' ';
      continue;
    }
    if (node.type !== 'comment') nodes.push(node);
  }
  if (nodes.length) parts.push({ nodes, combinator });
  return parts;
};

const inspectCompound = nodes => {
  let subjectAnim = false, inside = false;
  for (const node of nodes) {
    if (node.type === 'class' && animNames.has(node.value)) subjectAnim = true;
    if (node.type !== 'pseudo' || !isWhere(node.value)) continue;
    for (const alt of node.nodes ?? []) {
      const state = inspectSelector(alt);
      if (state.subjectAnim) subjectAnim = true;
      else if (state.applies) inside = true;
    }
  }
  return { subjectAnim, inside };
};

const inspectSelector = selector => {
  const parts = compoundsOf(selector);
  let inherited = false, subjectAnim = false, applies = false;
  for (let i = 0; i < parts.length; i++) {
    const { subjectAnim: anim, inside } = inspectCompound(parts[i].nodes);
    const effective = anim || inside || inherited;
    const last = i === parts.length - 1;
    if (last) { subjectAnim = anim || inside; applies = effective; break; }
    const next = parts[i + 1].combinator;
    inherited = (next === ' ' || next === '>') ? effective : inherited;
  }
  return { subjectAnim, applies };
};

const appliesToAnimation = selector => {
  const ast = parseRoot(selector);
  return !!ast && ast.nodes.some(node => inspectSelector(node).applies);
};

const selectorsOf = rule => {
  let ast = null;
  for (let current = rule; current; current = current.parent) {
    if (current.type === 'atrule' && conditionalAt.test(current.name)) continue;
    if (current.type !== 'rule') break;
    const own = parseRoot((current.selectors ?? [current.selector]).join(','));
    if (!own) return [];
    ast = ast ? flattenNestedSelector(ast, own) : own;
  }
  return ast ? ast.nodes.map(node => String(node)) : [rule.selector];
};

const owningRule = decl => {
  for (let current = decl.parent; current; current = current.parent) {
    if (current.type === 'rule') return current;
    if (current.type === 'atrule' && conditionalAt.test(current.name)) continue;
    return null;
  }
  return null;
};

const rule = enabled => (root, result) => {
  if (!enabled) return;
  root.walkDecls(/^(?:-webkit-)?filter$/i, decl => {
    const owner = owningRule(decl);
    if (!owner) return;
    if (selectorsOf(owner).some(appliesToAnimation)) stylelint.utils.report({ ruleName, result, node: decl, message });
  });
};
rule.ruleName = ruleName;
rule.messages = { rejected: message };
export default stylelint.createPlugin(ruleName, rule);
