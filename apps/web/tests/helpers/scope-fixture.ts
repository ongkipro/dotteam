import { env } from "cloudflare:workers";
import { resetCoordinationTables } from "./db-coordination-reset";
import { resetDomainTables } from "./db-domain-reset";
import { resetExecutionTables } from "./db-execution-reset";
import { resetProcessTables } from "./db-process-reset";
import { AT, VALID_ROWS, insertStatement, type Row, type StorageTable } from "./db-process-rows";

// Synthetic people, scopes and records for the `KP-R1` predicates (TASK-197).
// `author` is a Staff member without a team who owns every document and run
// and captured most requests. Documents are created by `staffA` and templates
// by `directorA`: having created a record gives no right. `accountable` is a
// Director without a team who is the accountable owner of project A. `both` is
// a Staff member of teams A and B.

const MEMBERS = {
  owner: { role: "owner", teams: [] },
  directorA: { role: "director", teams: ["a"] },
  ctoA: { role: "cto", teams: ["a"] },
  staffA: { role: "staff", teams: ["a"] },
  directorB: { role: "director", teams: ["b"] },
  ctoB: { role: "cto", teams: ["b"] },
  staffB: { role: "staff", teams: ["b"] },
  both: { role: "staff", teams: ["a", "b"] },
  author: { role: "staff", teams: [] },
  accountable: { role: "director", teams: [] },
  suspended: { role: "director", teams: ["a"], status: "suspended" },
  removed: { role: "cto", teams: ["a"], status: "removed" },
} as const;
export type Person = keyof typeof MEMBERS;
export const PEOPLE = Object.keys(MEMBERS) as Person[];

/** `sharedAB` has both teams, `closedA` is completed and archived. */
const PROJECTS = {
  projectA: { teams: ["a"], owner: "accountable" },
  projectB: { teams: ["b"], owner: "owner" },
  sharedAB: { teams: ["a", "b"], owner: "owner" },
  closedA: { teams: ["a"], owner: "owner" },
} as const;

const project = (id: keyof typeof PROJECTS): Row => ({ scope_type: "project", project_id: id, team_id: null });
const team = (id: "a" | "b"): Row => ({ scope_type: "team", project_id: null, team_id: id });
const ORGANIZATION: Row = { scope_type: "organization", project_id: null, team_id: null };

/** Every scope by name; a run with the same id stands in each of them. */
export const SCOPES = {
  projectA: project("projectA"),
  projectB: project("projectB"),
  sharedAB: project("sharedAB"),
  closedA: project("closedA"),
  teamA: team("a"),
  teamB: team("b"),
  organization: ORGANIZATION,
};
export type ScopeName = keyof typeof SCOPES;

const PUBLISHED: Row = { published_version: 1, published_revision: 1 };
const NEWER_DRAFT: Row = { ...PUBLISHED, current_revision: 2 };
const ARCHIVED: Row = { archived_at: AT, archived_by_user_id: "owner" };

const DOCUMENTS: Record<string, Row> = {
  projectA_draft: project("projectA"),
  projectB_published: { ...project("projectB"), ...PUBLISHED },
  closedA_draft: project("closedA"),
  teamA_draft: team("a"),
  teamA_archived: { ...team("a"), ...ARCHIVED },
  teamB_published: { ...team("b"), ...PUBLISHED },
  organization_draft: ORGANIZATION,
  organization_published: { ...ORGANIZATION, ...PUBLISHED },
  organization_newerDraft: { ...ORGANIZATION, ...NEWER_DRAFT },
  organization_archived: { ...ORGANIZATION, ...PUBLISHED, ...ARCHIVED },
  organization_archivedDraft: { ...ORGANIZATION, ...ARCHIVED },
};

const TEMPLATE_PUBLISHED: Row = { latest_version: 1, published_draft_revision: 1 };
const TEMPLATES: Record<string, Row> = {
  teamA_draft: team("a"),
  teamA_published: { ...team("a"), ...TEMPLATE_PUBLISHED },
  teamA_newerDraft: { ...team("a"), ...TEMPLATE_PUBLISHED, draft_revision: 2 },
  teamA_archived: { ...team("a"), ...TEMPLATE_PUBLISHED, ...ARCHIVED },
  organization_draft: ORGANIZATION,
  organization_published: { ...ORGANIZATION, ...TEMPLATE_PUBLISHED },
  organization_archived: { ...ORGANIZATION, ...TEMPLATE_PUBLISHED, ...ARCHIVED },
  organization_archivedDraft: { ...ORGANIZATION, ...ARCHIVED },
};

const REQUESTS: Record<string, Row> = {
  projectA_byAuthor: { project_id: "projectA", captured_by_user_id: "author" },
  projectB_byDirectorA: { project_id: "projectB", captured_by_user_id: "directorA" },
  closedA_byAuthor: { project_id: "closedA", captured_by_user_id: "author" },
  none_byAuthor: { captured_by_user_id: "author" },
  none_bySuspended: { captured_by_user_id: "suspended" },
};

function rows(table: StorageTable, records: Record<string, Row>, shared: Row = {}) {
  // Without the scope columns of the valid row, so that each record states its own.
  const valid = Object.fromEntries(
    Object.entries(VALID_ROWS[table]).filter(([name]) => !["scope_type", "project_id", "team_id"].includes(name)),
  );
  return Object.entries(records).map(([id, row]) => insertStatement(table, { ...valid, ...shared, ...row, id }));
}

export async function seedScopeFixture(): Promise<void> {
  await resetProcessTables();
  await resetCoordinationTables();
  await resetExecutionTables();
  await resetDomainTables();
  const people = Object.entries(MEMBERS);
  await env.DB.batch([
    ...people.flatMap(([id, member]) => [
      insertStatement("user", { id, name: `Synthetic ${id}`, email: `${id.toLowerCase()}@dotteam.test` }),
      insertStatement("member", {
        id: `member-${id}`,
        user_id: id,
        role: member.role,
        status: "status" in member ? member.status : "active",
      }),
    ]),
    ...["a", "b"].map((id) => insertStatement("team", { id, name: id, name_normalized: id })),
    ...people.flatMap(([user_id, { teams }]) =>
      teams.map((team_id) => insertStatement("team_membership", { team_id, user_id })),
    ),
    ...Object.entries(PROJECTS).flatMap(([id, { teams, owner }]) => [
      insertStatement("project", {
        id,
        name: id,
        name_normalized: id.toLowerCase(),
        owner_user_id: owner,
        created_by_user_id: "owner",
        ...(id === "closedA" ? { lifecycle: "completed", ...ARCHIVED } : {}),
      }),
      ...teams.map((team_id) => insertStatement("project_team", { project_id: id, team_id })),
    ]),
    ...rows("document", DOCUMENTS, { owner_user_id: "author", created_by_user_id: "staffA" }),
    ...rows("workflow", TEMPLATES, { created_by_user_id: "directorA" }),
    insertStatement("workflow_version", {
      ...VALID_ROWS.workflow_version,
      workflow_id: "organization_published",
      version: 1,
      change_note: null,
      published_by_user_id: "owner",
    }),
    ...rows("workflow_run", SCOPES, {
      workflow_id: "organization_published",
      owner_user_id: "author",
      started_by_user_id: "author",
    }),
    ...rows("intake_item", REQUESTS),
  ]);
}
