// Only loaded in the ESLint child. Project builds keep the TypeScript 7 CLI.
const Module = require('node:module');
const ts6 = require.resolve('@typescript/typescript6');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  return request === 'typescript' ? ts6 : resolve.call(this, request, parent, ...rest);
};
// Cover native ESM imports too; typescript-eslint currently uses require().
Module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript') return { url: require('node:url').pathToFileURL(ts6).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
