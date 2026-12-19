import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Local D1/R2 state for the Playwright run (`vite preview --mode e2e`);
 * `tests/e2e/prepare-state.mjs` recreates the same directory before each run.
 */
const E2E_STATE_PATH = ".wrangler/e2e-state";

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
      persistState: mode === "e2e" ? { path: E2E_STATE_PATH } : true,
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
