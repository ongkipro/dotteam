import { config } from "zod";

/**
 * Side-effect module imported first by `main.tsx` (TASK-043). zod 4 probes
 * `new Function("")` when it builds an object schema to decide on its JIT
 * parser; the static CSP (`script-src 'self'`) blocks that probe and the
 * browser reports a `script-src` violation on every page, even though zod
 * catches the error. `jitless` skips the probe and the JIT. It must run
 * before any module builds a schema, so it is the first import of the entry.
 */
config({ jitless: true });
