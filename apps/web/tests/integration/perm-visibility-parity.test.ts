/// <reference types="vite/client" />
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { renderGuardedRootCondition } from "../../src/db/guarded-root-conditions";
import { fileReadableByActorSql } from "../../src/lib/files/file-read-scope";
import { markInboxItemRead } from "../../src/lib/inbox/inbox-read-state";
import { listInboxItems } from "../../src/lib/inbox/inbox-read";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { activeMemberSeesProjectSql, projectVisibleToUserSql } from "../../src/lib/permissions/project-visibility-sql";
import { resetCoordinationTables } from "../helpers/db-coordination-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { insertFileEvidence, insertSyntheticFileRows, resetFileEvidenceTables } from "../helpers/files-evidence";
import {
  PERM_ABSENT_PROJECT_ID,
  PERM_PROJECTS,
  PERM_USERS,
  findVisibleProject,
  permDb,
  seedPermFixture,
} from "../helpers/perm-fixture";

// TASK-078 `B03-L1-02`: every SQL form of the TASK-050 predicate comes from
// `project-visibility-sql.ts`. For every TASK-050 fixture actor (including the
// suspended Director E and an unknown user) and every project (plus an absent
// id), the read predicate, the guarded-write conditions (`actor_sees_project`
// on a project, task and handover row, `actor_sees_handover`), the file scope
// and the inbox read state agree, before and after a team change.

const ACTORS = { ...PERM_USERS, unknown: "perm-user-unknown" } as const;
const PROJECT_IDS = [...Object.values(PERM_PROJECTS), PERM_ABSENT_PROJECT_ID];

const taskOf = (projectId: string) => `parity-task-${projectId}`;
const fileOf = (projectId: string) => `parity-file-${projectId}`;
const handoverOf = (projectId: string) => `parity-handover-${projectId}`;
const notificationOf = (userId: string, projectId: string) => `parity-note-${userId}-${projectId}`;
const SEED_PROJECTS = Object.values(PERM_PROJECTS);

async function seed(): Promise<void> {
  await resetCoordinationTables();
  await resetFileEvidenceTables();
  await env.DB.batch(
    ["file_revision", "file_object", "upload_reservation"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  );
  await resetDomainTables();
  await seedPermFixture();
  const { results: teams } = await env.DB.prepare("SELECT project_id, team_id FROM project_team ORDER BY team_id").all<{
    project_id: string;
    team_id: string;
  }>();
  for (const projectId of SEED_PROJECTS) {
    await env.DB.prepare(
      "INSERT INTO task (id, project_id, title, title_normalized, created_by_user_id) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(taskOf(projectId), projectId, "Parity task", "parity task", PERM_USERS.owner)
      .run();
    const revisionId = await insertSyntheticFileRows(fileOf(projectId), PERM_USERS.owner);
    await insertFileEvidence({ taskId: taskOf(projectId), fileRevisionId: revisionId, addedByUserId: PERM_USERS.owner });
    const [sending, receiving] = [
      teams.find((row) => row.project_id === projectId)?.team_id ?? "",
      "perm-team-z",
    ];
    await env.DB.prepare(
      `INSERT INTO handover (id, project_id, title, title_normalized, sending_team_id, receiving_team_id, custody_team_id, created_by_user_id)
       VALUES (?, ?, 'Parity handover', 'parity handover', ?, ?, ?, ?)`,
    )
      .bind(handoverOf(projectId), projectId, sending, receiving, sending, PERM_USERS.owner)
      .run();
    // One informational item per recipient, from an actor who is never the recipient.
    await env.DB.batch(
      Object.values(PERM_USERS).map((userId) =>
        env.DB.prepare(
          `INSERT INTO notification (id, recipient_user_id, kind, action_required, project_id, task_id, actor_user_id, dedup_key)
           VALUES (?, ?, 'task_accepted', 0, ?, ?, ?, ?)`,
        ).bind(
          notificationOf(userId, projectId),
          userId,
          projectId,
          taskOf(projectId),
          userId === PERM_USERS.owner ? PERM_USERS.a : PERM_USERS.owner,
          `task_accepted:${taskOf(projectId)}:${userId}`,
        ),
      ),
    );
  }
}

async function holds(condition: { sql: string; params: (string | null)[] }): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT ${condition.sql} AS holds`)
    .bind(...condition.params)
    .first<{ holds: number }>();
  return row?.holds === 1;
}

async function readsProject(userId: string, projectId: string): Promise<boolean> {
  return (await findVisibleProject(await loadActorScope(permDb(), userId), projectId)) !== null;
}

async function writeConditions(userId: string, projectId: string): Promise<boolean[]> {
  return Promise.all([
    holds(renderGuardedRootCondition({ kind: "actor_sees_project" }, userId, { table: "project", rowId: projectId })),
    holds(renderGuardedRootCondition({ kind: "actor_sees_project" }, userId, { table: "task", rowId: taskOf(projectId) })),
    holds(
      renderGuardedRootCondition({ kind: "actor_sees_project" }, userId, {
        table: "handover",
        rowId: handoverOf(projectId),
      }),
    ),
    holds(
      renderGuardedRootCondition({ kind: "actor_sees_handover" }, userId, {
        table: "handover",
        rowId: handoverOf(projectId),
      }),
    ),
    holds(
      renderGuardedRootCondition({ kind: "actor_sees_project" }, userId, {
        table: "milestone",
        createValues: { project_id: projectId },
      }),
    ),
  ]);
}

async function readsFile(userId: string, projectId: string): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 AS found FROM file_object f WHERE f.id = ? AND ${fileReadableByActorSql("f")}`)
    .bind(fileOf(projectId), userId)
    .first<{ found: number }>();
  return row !== null;
}

async function marksInboxItem(userId: string, projectId: string): Promise<boolean> {
  await env.DB.prepare("UPDATE notification SET read_at = NULL WHERE id = ?").bind(notificationOf(userId, projectId)).run();
  return (await markInboxItemRead(permDb(), userId, notificationOf(userId, projectId))) !== null;
}

async function listsInboxItem(userId: string, projectId: string): Promise<boolean> {
  const scope = await loadActorScope(permDb(), userId);
  if (scope === null) {
    return false;
  }
  const items = await listInboxItems(permDb(), scope, "updates", { after: null, fetchLimit: 50 });
  return items.some((item) => item.id === notificationOf(userId, projectId));
}

async function expectParity(): Promise<void> {
  for (const userId of Object.values(ACTORS)) {
    for (const projectId of PROJECT_IDS) {
      const visible = await readsProject(userId, projectId);
      const absent = projectId === PERM_ABSENT_PROJECT_ID;
      const label = `${userId} on ${projectId}`;
      expect(await writeConditions(userId, projectId), label).toEqual(
        // A create's anchor is the bound project id, so an absent project never holds either.
        [visible, visible, visible, visible, visible],
      );
      if (absent) {
        expect(visible, label).toBe(false);
        continue;
      }
      // The fixture files are created by the owner user, who also reads them as
      // their creator (after a demotion too); every other actor only through the project.
      expect(await readsFile(userId, projectId), label).toBe(visible || userId === PERM_USERS.owner);
      if (userId !== ACTORS.unknown) {
        expect(await marksInboxItem(userId, projectId), label).toBe(visible);
        expect(await listsInboxItem(userId, projectId), label).toBe(visible);
      }
    }
  }
}

describe("single TASK-050 predicate parity (reads, writes, files, inbox)", () => {
  beforeAll(seed);

  it("agrees for every fixture actor and project", async () => {
    // Fixture sanity: A sees P and Q only, B sees P and R, C sees nothing.
    expect(await readsProject(PERM_USERS.a, PERM_PROJECTS.r)).toBe(false);
    expect(await readsProject(PERM_USERS.b, PERM_PROJECTS.r)).toBe(true);
    expect(await readsProject(PERM_USERS.c, PERM_PROJECTS.p)).toBe(false);
    await expectParity();
  });

  it("agrees after a team change, a suspension and a demotion take effect", async () => {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO team_membership (team_id, user_id) VALUES ('perm-team-y', ?)").bind(PERM_USERS.c),
      env.DB.prepare("DELETE FROM team_membership WHERE team_id = 'perm-team-x' AND user_id = ?").bind(PERM_USERS.a),
      env.DB.prepare("UPDATE member SET status = 'suspended' WHERE user_id = ?").bind(PERM_USERS.s),
      env.DB.prepare("UPDATE member SET role = 'director' WHERE user_id = ?").bind(PERM_USERS.owner),
    ]);
    expect(await readsProject(PERM_USERS.c, PERM_PROJECTS.r)).toBe(true);
    expect(await readsProject(PERM_USERS.a, PERM_PROJECTS.q)).toBe(false);
    expect(await readsProject(PERM_USERS.owner, PERM_PROJECTS.r)).toBe(false);
    await expectParity();
  });
});

describe("projectVisibleToUserSql", () => {
  it("accepts only a placeholder or a qualified column as the user", () => {
    expect(() => projectVisibleToUserSql("project", "'x' OR 1 = 1", null)).toThrow(TypeError);
    expect(() => projectVisibleToUserSql('project" --', "?", null)).toThrow(TypeError);
    expect(() => projectVisibleToUserSql("project", "?", "bad-prefix")).toThrow(TypeError);
  });
});

describe("activeMemberSeesProjectSql", () => {
  const projectById = { sql: "?", params: [PERM_PROJECTS.p] };

  it("accepts only a placeholder or a qualified column as the user", () => {
    expect(() => activeMemberSeesProjectSql({ sql: PERM_USERS.a, params: [] }, projectById, "visible")).toThrow(
      TypeError,
    );
    expect(() =>
      activeMemberSeesProjectSql({ sql: "'x' OR 1 = 1", params: [] }, projectById, "visible"),
    ).toThrow(TypeError);
    expect(() =>
      activeMemberSeesProjectSql({ sql: "? OR 1 = 1 --", params: [PERM_USERS.a] }, projectById, "visible"),
    ).toThrow(TypeError);
    expect(() =>
      activeMemberSeesProjectSql({ sql: "?", params: [PERM_USERS.a] }, projectById, "bad-prefix"),
    ).toThrow(TypeError);
  });

  it("rejects a fragment whose placeholders and parameters differ", () => {
    // User: a placeholder without its value, a column with a stray value.
    expect(() => activeMemberSeesProjectSql({ sql: "?", params: [] }, projectById, "visible")).toThrow(TypeError);
    expect(() =>
      activeMemberSeesProjectSql({ sql: '"member"."user_id"', params: [PERM_USERS.a] }, projectById, "visible"),
    ).toThrow(TypeError);
    // Project: raw text binding nothing, or a value with no placeholder.
    expect(() =>
      activeMemberSeesProjectSql({ sql: "?", params: [PERM_USERS.a] }, { sql: `'${PERM_PROJECTS.p}'`, params: [] }, "visible"),
    ).toThrow(TypeError);
    expect(() =>
      activeMemberSeesProjectSql(
        { sql: "?", params: [PERM_USERS.a] },
        { sql: '"notification"."project_id"', params: [PERM_PROJECTS.p] },
        "visible",
      ),
    ).toThrow(TypeError);
    expect(() =>
      activeMemberSeesProjectSql({ sql: "?", params: [PERM_USERS.a] }, { sql: "(? OR ?)", params: [PERM_PROJECTS.p] }, "visible"),
    ).toThrow(TypeError);
  });

  it("binds a matching user and project in order", () => {
    expect(() =>
      activeMemberSeesProjectSql({ sql: "?", params: [PERM_USERS.a] }, { sql: '"notification"."project_id"', params: [] }, "visible"),
    ).not.toThrow();
    const rendered = activeMemberSeesProjectSql({ sql: "?", params: [PERM_USERS.a] }, projectById, "visible");
    expect(rendered.params).toEqual([PERM_USERS.a, PERM_PROJECTS.p]);
    expect(rendered.sql.split("?").length - 1).toBe(2);
  });
});

// Static guard (Reopen Condition "duplicate visibility SQL reappears"): the
// arm "accountable owner OR a participating team's member" is written as
// `owner_user_id` followed by a `project_team` ⋈ `team_membership` subquery.
// Drizzle names are folded to their SQL spelling before the scan.
const SOURCES = {
  ...import.meta.glob<string>("../../src/**/*.ts", { query: "?raw", import: "default", eager: true }),
  ...import.meta.glob<string>("../../worker/**/*.ts", { query: "?raw", import: "default", eager: true }),
};
const VISIBILITY_ARM_SHAPE = /owner_user_id[^;]{0,400}?project_team[^;]{0,300}?team_membership/g;

/** Files allowed to hold the shape, with the reason; any other file fails. */
const ALLOWED_SHAPES: Readonly<Record<string, string>> = {
  // The sole documented exception: the inverted member picker `memberSeesProject`.
  "../../src/lib/tasks/task-read.ts": "memberSeesProject",
  // Not visibility: projects that lose their owner's team when a member leaves a team.
  "../../src/db/guarded-root-conditions.ts": "PROJECTS_LOSING_OWNER_TEAM_SQL",
};

describe("project visibility SQL has one source", () => {
  it("finds the predicate shape only in the allowed files, once each", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(50);
    const found: Record<string, number> = {};
    for (const [path, source] of Object.entries(SOURCES)) {
      const folded = source
        .replaceAll("ownerUserId", "owner_user_id")
        .replaceAll("projectTeam", "project_team")
        .replaceAll("teamMembership", "team_membership");
      const count = folded.match(VISIBILITY_ARM_SHAPE)?.length ?? 0;
      if (count > 0) {
        found[path] = count;
      }
    }
    expect(found).toEqual(Object.fromEntries(Object.keys(ALLOWED_SHAPES).map((path) => [path, 1])));
    expect(SOURCES["../../src/lib/tasks/task-read.ts"]).toContain("memberSeesProject");
    expect(SOURCES["../../src/db/guarded-root-conditions.ts"]).toContain("PROJECTS_LOSING_OWNER_TEAM_SQL");
  });

  it("documents the member-picker exception in the module header", () => {
    expect(SOURCES["../../src/lib/permissions/project-visibility-sql.ts"]).toContain(
      "Sole exception: the inverted member picker `memberSeesProject`",
    );
  });
});
