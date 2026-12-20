import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// TASK-034 `delivery.static-guards`: migration SQL formats timestamps with
// strftime('%Y-%m-%dT%H:%M:%SZ', ...) only (DEC-029 (5)); SQLite keywords and
// function names are case-insensitive, so the scan is too. The whole file is
// scanned, so a call split across lines (`datetime` / `(`) is found and
// reported at the line where it starts (TASK-056).
const MIGRATIONS_DIR = new URL("../../drizzle/", import.meta.url);
const FORBIDDEN_TIMESTAMP_SQL = /\bdatetime\s*\(|\bcurrent_timestamp\b/gi;

interface TimestampSqlFinding {
  file: string;
  line: number;
  text: string;
}

function findForbiddenTimestampSql(file: string, sql: string): TimestampSqlFinding[] {
  const lines = sql.split("\n");
  return [...sql.matchAll(FORBIDDEN_TIMESTAMP_SQL)].map((match) => {
    const line = sql.slice(0, match.index).split("\n").length;
    return { file, line, text: (lines[line - 1] ?? "").trim() };
  });
}

function listMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

describe("apps/web/drizzle/*.sql timestamp scan (TASK-034)", () => {
  it("finds no datetime( or CURRENT_TIMESTAMP in any migration", () => {
    const files = listMigrationFiles();
    expect(files).toContain("0000_spike_schema.sql");
    expect(files).toContain("0004_domain_schema_v1.sql");
    const findings = files.flatMap((file) =>
      findForbiddenTimestampSql(file, readFileSync(new URL(file, MIGRATIONS_DIR), "utf8")),
    );
    expect(findings).toEqual([]);
  });

  it("reports each synthetic violating line", () => {
    const sql = [
      "CREATE TABLE `probe` (",
      "\t`created_at` text DEFAULT CURRENT_TIMESTAMP NOT NULL,",
      "\t`updated_at` text DEFAULT (datetime('now')) NOT NULL,",
      "\t`seen_at` text DEFAULT (DATETIME ('now', '+7 hours')),",
      "\t`checked_at` text DEFAULT current_timestamp,",
      "\t`kept_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL",
      ");",
    ].join("\n");
    expect(findForbiddenTimestampSql("probe.sql", sql).map((finding) => finding.line)).toEqual([
      2, 3, 4, 5,
    ]);
  });

  it("reports a datetime call split across lines once, at its first line", () => {
    const sql = [
      "CREATE TABLE `probe` (",
      "\t`updated_at` text DEFAULT (datetime",
      "\t\t('now')) NOT NULL",
      ");",
    ].join("\n");
    expect(findForbiddenTimestampSql("probe.sql", sql)).toEqual([
      { file: "probe.sql", line: 2, text: "`updated_at` text DEFAULT (datetime" },
    ]);
  });

  it("accepts strftime timestamps and look-alike identifiers", () => {
    const sql = [
      "CREATE INDEX `project_updated_at_idx` ON `project` (`updated_at`);",
      "\t`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) NOT NULL,",
      "\t`last_datetime` text,",
      "\t`current_timestamp_label` text,",
    ].join("\n");
    expect(findForbiddenTimestampSql("probe.sql", sql)).toEqual([]);
  });
});
