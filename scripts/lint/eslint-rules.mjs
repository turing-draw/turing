const property = node => node?.type === 'MemberExpression' ? (node.computed ? node.property.value : node.property.name) : null;
const wrapTypes = new Set(['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'TSSatisfiesExpression', 'ChainExpression', 'ParenthesizedExpression']);
const skipWraps = node => {
  let current = node;
  while (current && wrapTypes.has(current.type)) current = current.parent;
  return current;
};
const unwrap = node => {
  let current = node;
  while (current && wrapTypes.has(current.type)) current = current.expression ?? current.argument;
  return current;
};
const skipToId = node => unwrap(node)?.type === 'Identifier' ? unwrap(node) : null;
const meta = message => ({ type: 'problem', schema: [], messages: { fix: message } });
export const waitMessage = 'e2e 禁止 waitForTimeout；改用 cameraSettled、locator.waitFor、waitForFunction 或 expect 等待实际条件。';
export const timerMessage = '会在断言结束后仍挂起的长定时器必须 .unref()；或在 finally 中 clearTimeout/clearInterval。不要 unref 正在 await 的短 sleep 或必须开火的 process deadline。';

export default {
  rules: {
    'no-fixed-wait': {
      meta: meta(waitMessage),
      create: context => ({ MemberExpression(node) {
        if (property(node) === 'waitForTimeout') context.report({ node, messageId: 'fix' });
      }, Property(node) {
        if (node.parent.type === 'ObjectPattern' && (node.key.name ?? node.key.value) === 'waitForTimeout') context.report({ node, messageId: 'fix' });
      } }),
    },
    'no-refed-long-timer': {
      meta: meta(timerMessage),
      create(context) {
        const source = context.sourceCode;
        const calls = [];
        const variableFor = (node, name) => {
          for (let scope = source.getScope(node); scope; scope = scope.upper) if (scope.set.has(name)) return scope.set.get(name);
        };
        const duration = (node, seen = new Set()) => {
          if (node?.type === 'Literal' && typeof node.value === 'number') return node.value;
          if (node?.type === 'Identifier') {
            const variable = variableFor(node, node.name);
            if (!variable || seen.has(variable)) return NaN;
            seen.add(variable);
            const def = variable.defs[0];
            return def?.parent?.kind === 'const' ? duration(def.node.init, seen) : NaN;
          }
          if (node?.type === 'BinaryExpression') {
            const a = duration(node.left, new Set(seen)), b = duration(node.right, new Set(seen));
            return node.operator === '*' ? a * b : node.operator === '+' ? a + b : NaN;
          }
          return NaN;
        };
        const isCall = (node, name) => node?.type === 'CallExpression' && (node.callee.name === name || property(node.callee) === name);
        return {
          CallExpression(node) { calls.push(node); },
          'Program:exit'() {
            for (const node of calls) {
              const name = node.callee.name ?? property(node.callee);
              if (!['setTimeout', 'setInterval'].includes(name)) continue;
              if (node.callee.type === 'MemberExpression' && !['global', 'globalThis'].includes(node.callee.object.name)) continue;
              // Browser timers do not hold Node's event loop open.
              if (source.getAncestors(node).some(n => n.type === 'CallExpression' && ['evaluate', 'evaluateAll', 'waitForFunction', 'addInitScript'].includes(property(n.callee)))) continue;
              const delay = node.arguments[1];
              if (name === 'setTimeout' && !(duration(delay) >= 5000)) continue;
              const callback = node.arguments[0];
              if (callback && calls.some(call => call.range[0] >= callback.range[0] && call.range[1] <= callback.range[1]
                && isCall(call, 'exit') && call.callee.object?.name === 'process')) continue;
              const parent = skipWraps(node.parent);
              if (property(parent) === 'unref' && skipWraps(parent.parent)?.type === 'CallExpression') continue;
              const binding = parent.type === 'VariableDeclarator' ? parent.id : parent.type === 'AssignmentExpression' ? unwrap(parent.left) : null;
              const sameMember = (a, b) => {
                a = unwrap(a); b = unwrap(b);
                if (!a || !b || a.type !== 'MemberExpression' || b.type !== 'MemberExpression' || property(a) !== property(b)) return false;
                const ao = unwrap(a.object), bo = unwrap(b.object);
                if (ao?.type === 'ThisExpression' && bo?.type === 'ThisExpression') return true;
                if (ao?.type === 'Identifier' && bo?.type === 'Identifier') return ao.name === bo.name;
                return ao && bo && source.getText(ao) === source.getText(bo);
              };
              if (binding?.type === 'MemberExpression' && calls.some(call => {
                const callee = unwrap(call.callee);
                return property(callee) === 'unref' && sameMember(callee.object, binding)
                  && source.getAncestors(call).find(n => n.type === 'MethodDefinition') === source.getAncestors(node).find(n => n.type === 'MethodDefinition');
              })) continue;
              if (binding?.type === 'Identifier') {
                const variable = variableFor(node, binding.name);
                const handled = variable?.references.some(({ identifier: id }) => {
                  const member = skipWraps(id.parent);
                  if (property(member) === 'unref' && skipWraps(member.parent)?.type === 'CallExpression') return true;
                  const call = skipWraps(id.parent);
                  // Explicit cleanup is valid too; unlike unref it preserves deadline behavior.
                  const arg = call?.arguments?.[0];
                  const argId = arg && (arg.type === 'Identifier' ? arg : wrapTypes.has(arg.type) ? skipToId(arg) : null);
                  return (isCall(call, 'clearTimeout') || isCall(call, 'clearInterval')) && argId === id;
                });
                if (handled) continue;
              }
              context.report({ node, messageId: 'fix' });
            }
          },
        };
      },
    },
  },
};
