import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./schema";

export type DotteamDb = DrizzleD1Database<typeof schema>;

/** Drizzle client over the Worker `DB` binding; create per request from `env`. */
export function createDb(d1: D1Database): DotteamDb {
  return drizzle(d1, { schema });
}
