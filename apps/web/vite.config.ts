import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
// @ts-expect-error TS5097: Vite's native config loader needs the `.ts` extension.
import { E2E_STATE_PATH } from "./tests/e2e/helpers/e2e-instance.ts";

const fromRoot = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig(({ mode }) => ({
  plugins: [
    // Must precede the React plugin: it generates `src/app/routeTree.gen.ts`
    // and splits route components.
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "./src/app/routes",
      generatedRouteTree: "./src/app/routeTree.gen.ts",
      quoteStyle: "double",
      semicolons: true,
    }),
    react(),
    tailwindcss(),
    cloudflare({
      // Local D1/R2 state for the Playwright run (`vite preview --mode e2e`);
      // `tests/e2e/prepare-state.mjs` recreates the same directory before each run.
      persistState: mode === "e2e" ? { path: E2E_STATE_PATH } : true,
      // Previews that start together would pick the same free inspector port.
      inspectorPort: mode === "e2e" ? false : undefined,
    }),
  ],
  resolve: {
    // Client-only aliases (shadcn layout). `src/lib/` stays Worker-only, so
    // `@/lib/utils` is the single `@/lib` entry and points into `src/app/`.
    alias: [
      { find: /^@\/components\//, replacement: `${fromRoot("./src/components")}/` },
      { find: /^@\/hooks\//, replacement: `${fromRoot("./src/app/hooks")}/` },
      { find: /^@\/lib\/utils$/, replacement: fromRoot("./src/app/lib/utils.ts") },
    ],
  },
}));
