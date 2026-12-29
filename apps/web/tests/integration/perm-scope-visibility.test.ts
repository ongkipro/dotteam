import { env } from "cloudflare:workers";
import { asc } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../../src/db/client";
import { document, intakeItem, workflow, workflowRun } from "../../src/db/schema";
import { intakeLedSql, intakeReadableSql } from "../../src/lib/permissions/intake-visibility-sql";
import { visibilitySqlToDrizzle, type RenderedVisibilitySql } from "../../src/lib/permissions/project-visibility-sql";
import {
  documentDraftReadableSql,
  documentReadableSql,
  namedScopeSql,
  scopeLedSql,
  scopeReadableSql,
  workflowReadableSql,
  workflowUsableInScopeSql,
} from "../../src/lib/permissions/scope-visibility-sql";
import { PEOPLE, SCOPES, seedScopeFixture, type Person, type ScopeName } from "../helpers/scope-fixture";

// TASK-197 (`KP-R1`, AC-14): who matches each predicate, as literal lists of
// people per record. Every list is read three ways: SQL text with one bound
// person, the Drizzle form, and SQL text with a column of an outer row.

type Predicate = (rowAlias: string, user: RenderedVisibilitySql, aliasPrefix: string) => RenderedVisibilitySql;
/** People per record id, in the order of `PEOPLE`; a record nobody matches is absent. */
type Matches = Record<string, string[]>;

const TABLES = { document, workflow, workflow_run: workflowRun, intake_item: intakeItem };
type TableName = keyof typeof TABLES;

const bound = (userId: string): RenderedVisibilitySql => ({ sql: "?", params: [userId] });
const PERSON_COLUMN: RenderedVisibilitySql = { sql: `"outer_user"."id"`, params: [] };
const CANDIDATES = [...PEOPLE, "nobody"];

function collect(pairs: readonly { person: string; id: string }[]): Matches {
  const matches: Matches = {};
  for (const person of CANDIDATES) {
    for (const { id } of pairs.filter((pair) => pair.person === person)) {
      (matches[id] ??= []).push(person);
    }
  }
  return matches;
}

/** The rows of `table` per person, after checking that all three forms agree. */
async function matchesOf(table: TableName, predicate: Predicate): Promise<Matches> {
  const db = createDb(env.DB);
  const source = TABLES[table];
  const asText: { person: string; id: string }[] = [];
  const asDrizzle: { person: string; id: string }[] = [];
  for (const person of CANDIDATES) {
    const text = predicate("listed", bound(person), "rule");
    expect(text.params).toEqual([person]);
    const { results } = await env.DB.prepare(`SELECT "id" FROM "${table}" AS "listed" WHERE ${text.sql}`)
      .bind(...text.params)
      .all<{ id: string }>();
    asText.push(...results.map(({ id }) => ({ person, id })));
    const listed = await db
      .select({ id: source.id })
      .from(source)
      .where(visibilitySqlToDrizzle(predicate(table, bound(person), "rule")))
      .orderBy(asc(source.id));
    asDrizzle.push(...listed.map(({ id }) => ({ person, id })));
  }
  const column = predicate("listed", PERSON_COLUMN, "rule");
  expect(column.params).toEqual([]);
  const { results: asColumn } = await env.DB.prepare(
    `SELECT "outer_user"."id" AS "person", "listed"."id" FROM "user" AS "outer_user" CROSS JOIN "${table}" AS "listed" WHERE ${column.sql}`,
  ).all<{ person: string; id: string }>();
  const matches = collect(asText);
  expect(collect(asDrizzle)).toEqual(matches);
  expect(collect(asColumn)).toEqual(matches);
  return matches;
}

/** The scopes, stored in runs, in which `person` may start `templateId`. */
async function usableScopes(templateId: string, person: string): Promise<string[]> {
  const rule = workflowUsableInScopeSql("template", "target", bound(person), "rule");
  expect(rule.params).toEqual([person]);
  const { results } = await env.DB.prepare(
    `SELECT "target"."id" FROM "workflow" AS "template" CROSS JOIN "workflow_run" AS "target"
     WHERE "template"."id" = ? AND ${rule.sql} ORDER BY "target"."rowid"`,
  )
    .bind(templateId, ...rule.params)
    .all<{ id: string }>();
  return results.map(({ id }) => id);
}

const inOrder = (people: readonly Person[]) => PEOPLE.filter((person) => people.includes(person));

const TEAM_A: Person[] = ["owner", "directorA", "ctoA", "staffA", "both"];
const TEAM_B: Person[] = ["owner", "directorB", "ctoB", "staffB", "both"];
const EITHER = inOrder([...TEAM_A, ...TEAM_B]);
const LEADS_A: Person[] = ["owner", "directorA", "ctoA"];
const LEADS_B: Person[] = ["owner", "directorB", "ctoB"];
const LEADERS: Person[] = ["owner", "directorA", "ctoA", "directorB", "ctoB", "accountable"];
const ACTIVE = PEOPLE.filter((person) => person !== "suspended" && person !== "removed");
/** The accountable owner sees project A without a team and does not lead it. */
const PROJECT_A = inOrder([...TEAM_A, "accountable"]);

const SCOPE_READERS: Record<ScopeName, Person[]> = {
  projectA: PROJECT_A,
  projectB: TEAM_B,
  sharedAB: EITHER,
  closedA: TEAM_A,
  teamA: TEAM_A,
  teamB: TEAM_B,
  organization: ACTIVE,
};
const SCOPE_LEADERS: Record<ScopeName, Person[]> = {
  projectA: LEADS_A,
  projectB: LEADS_B,
  sharedAB: inOrder([...LEADS_A, ...LEADS_B]),
  closedA: LEADS_A,
  teamA: LEADS_A,
  teamB: LEADS_B,
  organization: LEADERS,
};

const PREDICATES: readonly [name: string, table: TableName, predicate: Predicate][] = [
  ["scopeReadableSql", "workflow_run", scopeReadableSql],
  ["scopeLedSql", "workflow_run", scopeLedSql],
  ["documentReadableSql", "document", documentReadableSql],
  ["documentDraftReadableSql", "document", documentDraftReadableSql],
  ["workflowReadableSql", "workflow", workflowReadableSql],
  ["intakeReadableSql", "intake_item", intakeReadableSql],
  ["intakeLedSql", "intake_item", intakeLedSql],
];

beforeEach(seedScopeFixture);

describe("scope predicates (KP-R1)", () => {
  it("reads and leads each scope", async () => {
    expect(await matchesOf("workflow_run", scopeReadableSql)).toEqual(SCOPE_READERS);
    expect(await matchesOf("workflow_run", scopeLedSql)).toEqual(SCOPE_LEADERS);
  });

  it("judges a scope that only a request names, and never an absent one", async () => {
    const named = async (predicate: Predicate, scope: RenderedVisibilitySql, person: string) => {
      const rule = predicate("target", bound(person), "rule");
      const row = await env.DB.prepare(`SELECT 1 AS "holds" FROM ${scope.sql} WHERE ${rule.sql}`)
        .bind(...scope.params, ...rule.params)
        .first();
      return row !== null;
    };
    for (const [name, columns] of Object.entries(SCOPES) as [ScopeName, (typeof SCOPES)[ScopeName]][]) {
      const type = columns.scope_type as "project" | "team" | "organization";
      const id = (columns.project_id ?? columns.team_id) as string | null;
      const scope = namedScopeSql(type, id === null ? null : bound(id), "target");
      expect(scope.params).toHaveLength(id === null ? 0 : 1);
      for (const person of CANDIDATES) {
        expect(await named(scopeReadableSql, scope, person), `${person} reads ${name}`).toBe(
          (SCOPE_READERS[name] as string[]).includes(person),
        );
        expect(await named(scopeLedSql, scope, person), `${person} leads ${name}`).toBe(
          (SCOPE_LEADERS[name] as string[]).includes(person),
        );
      }
    }
    for (const type of ["project", "team"] as const) {
      // The id of the other kind of scope is absent too.
      for (const id of ["absent", type === "project" ? "a" : "projectA"]) {
        for (const person of CANDIDATES) {
          expect(await named(scopeReadableSql, namedScopeSql(type, bound(id), "target"), person)).toBe(false);
          expect(await named(scopeLedSql, namedScopeSql(type, bound(id), "target"), person)).toBe(false);
        }
      }
    }
  });

  it("matches nobody when the ids of a named scope do not fit its type", async () => {
    // A stored row cannot look like this (CHECK), the values of a create can.
    const source = (type: string, projectId: string, teamId: string) =>
      `(SELECT '${type}' AS "scope_type", ${projectId} AS "project_id", ${teamId} AS "team_id") AS "target"`;
    const holds = async (from: string, rule: RenderedVisibilitySql) =>
      (await env.DB.prepare(`SELECT 1 AS "holds" FROM "workflow" AS "template", ${from} WHERE "template"."id" = 'teamA_published' AND ${rule.sql}`)
        .bind(...rule.params)
        .first()) !== null;
    for (const from of [source("project", "NULL", "'a'"), source("team", "'projectA'", "NULL"), source("other", "'projectA'", "'a'")]) {
      for (const predicate of [scopeReadableSql, scopeLedSql]) {
        expect(await holds(from, predicate("target", bound("directorA"), "rule")), from).toBe(false);
      }
    }
    for (const from of [source("organization", "NULL", "'a'"), source("organization", "'projectA'", "NULL")]) {
      expect(await holds(from, workflowUsableInScopeSql("template", "target", bound("staffA"), "rule")), from).toBe(false);
    }
  });

  it("names a scope through a column of an outer row", async () => {
    const scope = namedScopeSql("project", { sql: `"request"."project_id"`, params: [] }, "target");
    const rule = scopeLedSql("target", bound("directorA"), "rule");
    const { results } = await env.DB.prepare(
      `SELECT "request"."id" FROM "intake_item" AS "request" WHERE EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${rule.sql}) ORDER BY 1`,
    )
      .bind(...rule.params)
      .all<{ id: string }>();
    expect(results.map(({ id }) => id)).toEqual(["closedA_byAuthor", "projectA_byAuthor"]);
  });
});

describe("document predicates (KP-R1)", () => {
  it("shows a project or team document with its draft to the scope, and an organization draft to leaders and its owner", async () => {
    const draftReaders = inOrder([...LEADERS, "author"]);
    const scoped = {
      projectA_draft: PROJECT_A,
      projectB_published: TEAM_B,
      closedA_draft: TEAM_A,
      teamA_draft: TEAM_A,
      teamA_archived: TEAM_A,
      teamB_published: TEAM_B,
      organization_draft: draftReaders,
      organization_archivedDraft: draftReaders,
    };
    expect(await matchesOf("document", documentReadableSql)).toEqual({
      ...scoped,
      organization_published: ACTIVE,
      organization_newerDraft: ACTIVE,
      organization_archived: ACTIVE,
    });
    expect(await matchesOf("document", documentDraftReadableSql)).toEqual({
      ...scoped,
      organization_published: draftReaders,
      organization_newerDraft: draftReaders,
      organization_archived: draftReaders,
    });
  });
});

describe("workflow predicates (KP-R1)", () => {
  it("shows a published template to its scope and a draft to the leaders of the scope", async () => {
    expect(await matchesOf("workflow", workflowReadableSql)).toEqual({
      teamA_draft: LEADS_A,
      teamA_published: TEAM_A,
      teamA_newerDraft: TEAM_A,
      teamA_archived: TEAM_A,
      organization_draft: LEADERS,
      organization_archivedDraft: LEADERS,
      organization_published: ACTIVE,
      organization_archived: ACTIVE,
    });
  });

  it("starts a team template in its team and the projects of that team only", async () => {
    const ownScopes = ["projectA", "sharedAB", "closedA", "teamA"];
    for (const person of ["owner", "directorA", "ctoA", "staffA", "both"]) {
      expect(await usableScopes("teamA_published", person), person).toEqual(ownScopes);
    }
    // They read the shared project, or project A itself, but not the template.
    for (const person of ["directorB", "ctoB", "staffB", "accountable", "author", "suspended", "removed", "nobody"]) {
      expect(await usableScopes("teamA_published", person), person).toEqual([]);
    }
  });

  it("starts an organization template in every scope the person reads", async () => {
    for (const person of CANDIDATES) {
      const readable = Object.keys(SCOPES).filter((name) =>
        (SCOPE_READERS[name as ScopeName] as string[]).includes(person),
      );
      expect(await usableScopes("organization_published", person), person).toEqual(readable);
    }
    expect(await usableScopes("organization_published", "staffA")).toEqual([
      "projectA",
      "sharedAB",
      "closedA",
      "teamA",
      "organization",
    ]);
  });

  it("starts no unpublished and no archived template, not even for the owner", async () => {
    for (const template of ["teamA_draft", "teamA_archived", "organization_draft", "organization_archived", "organization_archivedDraft"]) {
      for (const person of CANDIDATES) {
        expect(await usableScopes(template, person), `${person} ${template}`).toEqual([]);
      }
    }
  });

  it("gives the same full lists for every person, scope and template in all forms", async () => {
    const db = createDb(env.DB);
    const pair = (template: string, scope: string) => `${template} in ${scope}`;
    const stored: { person: string; id: string }[] = [];
    const named: { person: string; id: string }[] = [];
    const namedColumn: { person: string; id: string }[] = [];
    for (const person of CANDIDATES) {
      const rule = workflowUsableInScopeSql("template", "target", bound(person), "rule");
      const { results } = await env.DB.prepare(
        `SELECT "template"."id" AS "template", "target"."id" AS "scope" FROM "workflow" AS "template" CROSS JOIN "workflow_run" AS "target" WHERE ${rule.sql}`,
      )
        .bind(...rule.params)
        .all<{ template: string; scope: string }>();
      stored.push(...results.map(({ template, scope }) => ({ person, id: pair(template, scope) })));
    }
    const column = workflowUsableInScopeSql("template", "target", PERSON_COLUMN, "rule");
    expect(column.params).toEqual([]);
    const { results: storedColumn } = await env.DB.prepare(
      `SELECT "outer_user"."id" AS "person", "template"."id" || ' in ' || "target"."id" AS "id"
       FROM "user" AS "outer_user" CROSS JOIN "workflow" AS "template" CROSS JOIN "workflow_run" AS "target" WHERE ${column.sql}`,
    ).all<{ person: string; id: string }>();
    const targets: [name: string, scope: RenderedVisibilitySql][] = [
      ...Object.entries(SCOPES).map(([name, columns]): [string, RenderedVisibilitySql] => {
        const id = (columns.project_id ?? columns.team_id) as string | null;
        const type = columns.scope_type as "project" | "team" | "organization";
        return [name, namedScopeSql(type, id === null ? null : bound(id), "target")];
      }),
      ["absent project", namedScopeSql("project", bound("absent"), "target")],
      ["absent team", namedScopeSql("team", bound("absent"), "target")],
    ];
    for (const [name, scope] of targets) {
      for (const person of CANDIDATES) {
        const rule = workflowUsableInScopeSql("workflow", "target", bound(person), "rule");
        const listed = await db
          .select({ id: workflow.id })
          .from(workflow)
          .where(
            visibilitySqlToDrizzle({
              sql: `EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${rule.sql})`,
              params: [...scope.params, ...rule.params],
            }),
          );
        named.push(...listed.map(({ id }) => ({ person, id: pair(id, name) })));
      }
      const { results } = await env.DB.prepare(
        `SELECT "outer_user"."id" AS "person", "template"."id" FROM "user" AS "outer_user" CROSS JOIN "workflow" AS "template"
         WHERE EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${column.sql})`,
      )
        .bind(...scope.params)
        .all<{ person: string; id: string }>();
      namedColumn.push(...results.map(({ person, id }) => ({ person, id: pair(id, name) })));
    }
    const expected = Object.fromEntries([
      ...["teamA_published", "teamA_newerDraft"].flatMap((template) =>
        ["projectA", "sharedAB", "closedA", "teamA"].map((scope) => [pair(template, scope), TEAM_A]),
      ),
      ...Object.entries(SCOPE_READERS).map(([scope, people]) => [pair("organization_published", scope), people]),
    ]) as Matches;
    expect(collect(stored)).toEqual(expected);
    expect(collect(storedColumn)).toEqual(expected);
    expect(collect(named)).toEqual(expected);
    expect(collect(namedColumn)).toEqual(expected);
  });
});

describe("request predicates (KP-R1)", () => {
  it("shows a request to its project, its author and, without a project, to every leader", async () => {
    expect(await matchesOf("intake_item", intakeReadableSql)).toEqual({
      projectA_byAuthor: inOrder([...PROJECT_A, "author"]),
      projectB_byDirectorA: inOrder([...TEAM_B, "directorA"]),
      closedA_byAuthor: inOrder([...TEAM_A, "author"]),
      none_byAuthor: inOrder([...LEADERS, "author"]),
      none_bySuspended: LEADERS,
    });
  });

  it("lets the leaders of the project decide, or every leader without one, never the author as such", async () => {
    expect(await matchesOf("intake_item", intakeLedSql)).toEqual({
      projectA_byAuthor: LEADS_A,
      projectB_byDirectorA: LEADS_B,
      closedA_byAuthor: LEADS_A,
      none_byAuthor: LEADERS,
      none_bySuspended: LEADERS,
    });
  });
});

describe("current rows decide", () => {
  it.each(["suspended", "removed"])("closes every predicate for a %s member, the owner included", async (status) => {
    await env.DB.prepare("UPDATE member SET status = ?").bind(status).run();
    for (const [name, table, predicate] of PREDICATES) {
      expect(await matchesOf(table, predicate), name).toEqual({});
    }
    for (const person of CANDIDATES) {
      expect(await usableScopes("organization_published", person), person).toEqual([]);
    }
  });

  it("closes the records of a team with the membership and keeps what the person captured", async () => {
    await env.DB.prepare("DELETE FROM team_membership WHERE user_id = 'directorA'").run();
    const seen = async (table: TableName, predicate: Predicate) =>
      Object.entries(await matchesOf(table, predicate)).flatMap(([id, people]) =>
        people.includes("directorA") ? [id] : [],
      );
    expect(await seen("workflow_run", scopeReadableSql)).toEqual(["organization"]);
    expect(await seen("workflow_run", scopeLedSql)).toEqual(["organization"]);
    // Still a leader of the organization, but not of the team whose templates they created.
    expect((await seen("workflow", workflowReadableSql)).sort()).toEqual([
      "organization_archived",
      "organization_archivedDraft",
      "organization_draft",
      "organization_published",
    ]);
    expect((await seen("intake_item", intakeReadableSql)).sort()).toEqual([
      "none_byAuthor",
      "none_bySuspended",
      "projectB_byDirectorA",
    ]);
  });

  it("ends the draft and decision rights of a leader who becomes Staff", async () => {
    await env.DB.prepare("UPDATE member SET role = 'staff' WHERE user_id = 'directorA'").run();
    for (const [name, table, predicate, records] of [
      ["scopeLedSql", "workflow_run", scopeLedSql, []],
      ["intakeLedSql", "intake_item", intakeLedSql, []],
      ["workflowReadableSql", "workflow", workflowReadableSql, [
        "organization_archived", "organization_published", "teamA_archived", "teamA_newerDraft", "teamA_published",
      ]],
      ["documentDraftReadableSql", "document", documentDraftReadableSql, [
        "closedA_draft", "projectA_draft", "teamA_archived", "teamA_draft",
      ]],
    ] as const) {
      const matches = await matchesOf(table, predicate);
      const seen = Object.keys(matches).filter((id) => matches[id]?.includes("directorA"));
      expect(seen.sort(), name).toEqual(records);
    }
  });
});

describe("shape of the statements", () => {
  /** The templates a person may start in team A, as a list filters them. */
  const usableInTeamA: Predicate = (rowAlias, user, aliasPrefix) => {
    const scope = namedScopeSql("team", bound("a"), "target");
    const rule = workflowUsableInScopeSql(rowAlias, "target", user, aliasPrefix);
    return { sql: `EXISTS (SELECT 1 FROM ${scope.sql} WHERE ${rule.sql})`, params: [...scope.params, ...rule.params] };
  };

  it("answers a hidden and an absent record alike", async () => {
    for (const [table, predicate, hidden] of [
      ["document", documentReadableSql, "teamB_published"],
      ["document", documentReadableSql, "organization_draft"],
      ["workflow", workflowReadableSql, "teamA_draft"],
      ["workflow_run", scopeReadableSql, "teamB"],
      ["intake_item", intakeReadableSql, "none_byAuthor"],
    ] as const) {
      const rule = predicate("listed", bound("staffA"), "rule");
      const read = (id: string) =>
        env.DB.prepare(`SELECT * FROM "${table}" AS "listed" WHERE "listed"."id" = ? AND ${rule.sql}`)
          .bind(id, ...rule.params)
          .all()
          .then(({ results }) => results);
      expect(await env.DB.prepare(`SELECT 1 FROM "${table}" WHERE "id" = ?`).bind(hidden).first()).not.toBeNull();
      expect(await read(hidden)).toEqual([]);
      expect(await read("absent")).toEqual([]);
    }
  });

  it.each([
    ["document", documentReadableSql, "project_id = 'projectA' AND archived_at IS NULL ORDER BY title_normalized", "document_project_id_archived_at_title_normalized_idx"],
    ["document", documentReadableSql, "team_id = 'a' AND archived_at IS NULL ORDER BY title_normalized", "document_team_id_archived_at_title_normalized_idx"],
    ["document", documentDraftReadableSql, "scope_type = 'organization' AND archived_at IS NULL ORDER BY title_normalized", "document_scope_type_archived_at_title_normalized_idx"],
    ["document", documentReadableSql, "scope_type = 'organization' AND archived_at IS NULL ORDER BY title_normalized", "document_scope_type_archived_at_title_normalized_idx"],
    ["workflow", usableInTeamA, "team_id = 'a' AND archived_at IS NULL ORDER BY name_normalized", "workflow_team_id_archived_at_name_normalized_idx"],
    ["workflow", usableInTeamA, "scope_type = 'organization' AND archived_at IS NULL ORDER BY name_normalized", "workflow_scope_type_archived_at_name_normalized_idx"],
    ["workflow_run", scopeLedSql, "project_id = 'projectA' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_project_id_status_updated_at_id_idx"],
    ["workflow_run", scopeLedSql, "team_id = 'a' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_team_id_status_updated_at_id_idx"],
    ["workflow_run", scopeLedSql, "scope_type = 'organization' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_scope_type_status_updated_at_id_idx"],
    ["workflow", workflowReadableSql, "team_id = 'a' AND archived_at IS NULL ORDER BY name_normalized", "workflow_team_id_archived_at_name_normalized_idx"],
    ["workflow", workflowReadableSql, "scope_type = 'organization' AND archived_at IS NULL ORDER BY name_normalized", "workflow_scope_type_archived_at_name_normalized_idx"],
    ["workflow_run", scopeReadableSql, "project_id = 'projectA' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_project_id_status_updated_at_id_idx"],
    ["workflow_run", scopeReadableSql, "team_id = 'a' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_team_id_status_updated_at_id_idx"],
    ["workflow_run", scopeReadableSql, "scope_type = 'organization' AND status = 'active' ORDER BY updated_at DESC, id DESC", "workflow_run_scope_type_status_updated_at_id_idx"],
    ["intake_item", intakeReadableSql, "project_id = 'projectA' AND status = 'captured' ORDER BY updated_at DESC, id DESC", "intake_item_project_id_status_updated_at_id_idx"],
    ["intake_item", intakeReadableSql, "captured_by_user_id = 'author' ORDER BY updated_at DESC, id DESC", "intake_item_captured_by_user_id_updated_at_id_idx"],
    ["intake_item", intakeLedSql, "status = 'captured' ORDER BY updated_at DESC, id DESC", "intake_item_status_updated_at_id_idx"],
  ] as const)("starts a list of %s by its index and scans no table (%#)", async (table, predicate, list, index) => {
    const rule = predicate("listed", bound("staffA"), "rule");
    const [filter = "", order = ""] = list.split(" ORDER BY ");
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT "id" FROM "${table}" AS "listed" WHERE ${filter} AND ${rule.sql} ORDER BY ${order} LIMIT 26`,
    )
      .bind(...rule.params)
      .all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail);
    expect(plan[0]).toMatch(new RegExp(`^SEARCH listed USING (COVERING )?INDEX ${index} `));
    expect(plan.filter((detail) => /^SCAN (?!CONSTANT ROW|target)|TEMP B-TREE/.test(detail))).toEqual([]);
  });

  it("refuses raw text, a missing value and an outer alias that it would capture", () => {
    for (const [, , predicate] of PREDICATES) {
      expect(() => predicate("listed", { sql: "'owner'", params: [] }, "rule")).toThrow(TypeError);
      expect(() => predicate("listed", { sql: "?", params: [] }, "rule")).toThrow(TypeError);
      expect(() => predicate('listed" --', bound("owner"), "rule")).toThrow(TypeError);
      expect(() => predicate("listed", bound("owner"), "bad-prefix")).toThrow(TypeError);
      expect(() => predicate("listed", { sql: `"rule_person"."user_id"`, params: [] }, "rule")).toThrow(/prefix/);
      expect(() => predicate("rule_project", bound("owner"), "rule")).toThrow(/prefix/);
      expect(() => predicate("rule_project", bound("owner"), "Rule")).toThrow(/prefix/);
    }
    expect(() => workflowUsableInScopeSql("template", "rule_team", bound("owner"), "rule")).toThrow(/prefix/);
    expect(() => namedScopeSql("team", null, "target")).toThrow(TypeError);
    expect(() => namedScopeSql("organization", bound("a"), "target")).toThrow(TypeError);
    expect(() => namedScopeSql("team", { sql: "'a'", params: [] }, "target")).toThrow(TypeError);
  });
});
