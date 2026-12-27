#!/usr/bin/env node
// Starts the TypeScript source directly: Node >= 24 strips the types, so there
// is no build step. The workspace sources import each other without a file
// extension, which Node does not resolve on its own, so this hook adds `.ts`
// to a relative import made by a `.ts` file and changes nothing else.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isSourceImport = /^\.\.?\//.test(specifier) && context.parentURL?.endsWith(".ts");
    return nextResolve(isSourceImport && !specifier.endsWith(".ts") ? `${specifier}.ts` : specifier, context);
  },
});

const { main } = await import("../src/main.ts");
await main(process.argv.slice(2), process.env);
