import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// TASK-034 `delivery.static-guards`: every migrated `*_at` text column carries
// the DEC-029 round-trip CHECK (`"x_at" IS strftime('%Y-%m-%dT%H:%M:%SZ',
// "x_at")`) and every `*_date` and `*_on` column the calendar CHECK (`date("x_date") IS
// "x_date"`), read from the schema the migrations actually produce.
const PROBE_TABLE = "guard_probe_columns";

type ColumnCheckKind = "utc-second" | "calendar-date";

interface ColumnCheckGap {
  table: string;
  column: string;
  missing: ColumnCheckKind;
}

interface ColumnCheckScan {
  checked: { table: string; column: string; kind: ColumnCheckKind }[];
  gaps: ColumnCheckGap[];
}

/**
 * Case-insensitive pattern for an SQL keyword or identifier. The `strftime`
 * format literal stays case-sensitive (`%M` minutes vs `%m` month, `%S`
 * seconds vs `%s` epoch), so the regex itself carries no `i` flag (TASK-056).
 */
function anyCase(word: string): string {
  return [...word]
    .map((char) => {
      const lower = char.toLowerCase();
      const upper = char.toUpperCase();
      return lower === upper ? char : `[${lower}${upper}]`;
    })
    .join("");
}

/** SQLite identifier as written by Drizzle (`"x"`), by hand (`x`) or quoted (`` `x` ``, `[x]`). */
function identifierPattern(column: string): string {
  const name = anyCase(column);
  return `(?:"${name}"|\`${name}\`|\\[${name}\\]|\\b${name}\\b)`;
}

function requiredCheck(column: string, kind: ColumnCheckKind): RegExp {
  const id = identifierPattern(column);
  const check = anyCase("CHECK");
  const is = anyCase("IS");
  const strftime = anyCase("strftime");
  const date = anyCase("date");
  return kind === "utc-second"
    ? new RegExp(`${check}\\s*\\(\\s*${id}\\s+${is}\\s+${strftime}\\s*\\(\\s*'%Y-%m-%dT%H:%M:%SZ'\\s*,\\s*${id}\\s*\\)\\s*\\)`)
    : new RegExp(`${check}\\s*\\(\\s*${date}\\s*\\(\\s*${id}\\s*\\)\\s+${is}\\s+${id}\\s*\\)`);
}

function checkKindOf(column: string): ColumnCheckKind | null {
  if (column.endsWith("_at")) {
    return "utc-second";
  }
  if (column.endsWith("_date") || column.endsWith("_on")) {
    return "calendar-date";
  }
  return null;
}

async function listMigratedTables(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name <> 'd1_migrations' AND name <> ? ORDER BY name",
  )
    .bind(PROBE_TABLE)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function scanColumnChecks(tables: string[]): Promise<ColumnCheckScan> {
  const scan: ColumnCheckScan = { checked: [], gaps: [] };
  for (const table of tables) {
    const definition = await env.DB.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
      .bind(table)
      .first<{ sql: string }>();
    if (!definition) {
      throw new Error(`table ${table} is not in sqlite_master`);
    }
    const { results: columns } = await env.DB.prepare(
      "SELECT name FROM pragma_table_info(?) ORDER BY cid",
    )
      .bind(table)
      .all<{ name: string }>();
    for (const { name: column } of columns) {
      const kind = checkKindOf(column);
      if (!kind) {
        continue;
      }
      scan.checked.push({ table, column, kind });
      if (!requiredCheck(column, kind).test(definition.sql)) {
        scan.gaps.push({ table, column, missing: kind });
      }
    }
  }
  return scan;
}

describe("migrated *_at, *_date and *_on column CHECKs (TASK-034, TASK-136)", () => {
  it("finds the DEC-029 CHECK on every migrated *_at, *_date and *_on column", async () => {
    const tables = await listMigratedTables();
    expect(tables).toEqual(expect.arrayContaining(["project", "session", "file_object", "invitation"]));
    const scan = await scanColumnChecks(tables);
    // The scan must have seen the real timestamp and calendar columns.
    expect(scan.checked).toEqual(
      expect.arrayContaining([
        { table: "project", column: "start_date", kind: "calendar-date" },
        { table: "project", column: "target_date", kind: "calendar-date" },
        { table: "project", column: "updated_at", kind: "utc-second" },
        { table: "session", column: "expires_at", kind: "utc-second" },
        { table: "invitation", column: "accepted_at", kind: "utc-second" },
        { table: "document", column: "review_due_on", kind: "calendar-date" },
        { table: "workflow_run_step", column: "due_on", kind: "calendar-date" },
        { table: "client", column: "contract_end_on", kind: "calendar-date" },
      ]),
    );
    expect(scan.gaps).toEqual([]);
  });

  it("reports synthetic columns that lack or misstate the CHECK", async () => {
    await env.DB.prepare(`DROP TABLE IF EXISTS ${PROBE_TABLE}`).run();
    await env.DB.prepare(
      `CREATE TABLE ${PROBE_TABLE} (
        id text PRIMARY KEY NOT NULL,
        created_at text NOT NULL,
        legacy_at text CHECK(legacy_at IS strftime('%Y-%m-%d %H:%M:%S', legacy_at)),
        kept_at text,
        lower_at text check(lower_at is STRFTIME('%Y-%m-%dT%H:%M:%SZ', lower_at)),
        swapped_at text CHECK(swapped_at IS strftime('%Y-%M-%dT%H:%m:%sZ', swapped_at)),
        due_date text,
        review_on text,
        start_date text,
        CONSTRAINT "probe_kept_at_check" CHECK("kept_at" IS strftime('%Y-%m-%dT%H:%M:%SZ', "kept_at")),
        CONSTRAINT "probe_start_date_check" CHECK(date("start_date") IS "start_date")
      )`,
    ).run();
    try {
      const scan = await scanColumnChecks([PROBE_TABLE]);
      expect(scan.checked.map((entry) => entry.column)).toEqual([
        "created_at",
        "legacy_at",
        "kept_at",
        "lower_at",
        "swapped_at",
        "due_date",
        "review_on",
        "start_date",
      ]);
      // `lower_at` passes (keywords are case-insensitive); `swapped_at` fails
      // because its format swaps `%M`/`%m` and `%S`/`%s` (TASK-056).
      expect(scan.gaps).toEqual([
        { table: PROBE_TABLE, column: "created_at", missing: "utc-second" },
        { table: PROBE_TABLE, column: "legacy_at", missing: "utc-second" },
        { table: PROBE_TABLE, column: "swapped_at", missing: "utc-second" },
        { table: PROBE_TABLE, column: "due_date", missing: "calendar-date" },
        { table: PROBE_TABLE, column: "review_on", missing: "calendar-date" },
      ]);
    } finally {
      await env.DB.prepare(`DROP TABLE IF EXISTS ${PROBE_TABLE}`).run();
    }
  });
});
