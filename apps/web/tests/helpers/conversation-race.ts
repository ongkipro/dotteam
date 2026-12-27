import { env } from "cloudflare:workers";

// Races of guarded room and message writes (TASK-194, TASK-189), made with a
// barrier or a change right before one D1 batch, never with timing.

/** The real D1, but `gate` runs right before the first batch after a statement that matches `pattern`. */
export function beforeBatch(pattern: RegExp, gate: () => Promise<unknown>): { DB: D1Database; fired: () => boolean } {
  let pending = false;
  let done = false;
  const DB = new Proxy(env.DB, {
    get(target, property) {
      if (property === "prepare") {
        return (query: string) => {
          pending ||= pattern.test(query);
          return target.prepare(query);
        };
      }
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (pending && !done) {
            done = true;
            await gate();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { DB, fired: () => done };
}

/** The statement that only a guarded write prepares. */
export const GUARDED_WRITE = /INSERT INTO "?mutation_receipt"?/;

/** `count` databases whose guarded writes start only when all of them are ready to. */
export function writeTogether(count: number): { DB: D1Database; fired: () => boolean }[] {
  let release: () => void = () => undefined;
  const allReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  let waiting = 0;
  return Array.from({ length: count }, () =>
    beforeBatch(GUARDED_WRITE, () => {
      waiting += 1;
      if (waiting === count) release();
      return allReady;
    }),
  );
}
