import { WORKFLOW_VERSIONS_LISTED_MAX } from "@dotteam/shared/contracts/workflows";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listWorkflows } from "../../src/lib/workflows/template-read";
import { expectApiError } from "../helpers/api-envelope";
import {
  COORD_PROJECTS,
  COORD_TEAMS,
  COORD_USERS,
  removeTeamMembership,
  setMemberRole,
  type CoordinationApiFixture,
  type CoordinationApiMember,
} from "../helpers/coordination-fixture";
import {
  DELIVERY,
  DESIGN,
  ORGANIZATION,
  WORKFLOWS,
  archiveTemplate,
  committed,
  comparable,
  createTemplate,
  draftStep,
  publishDraft,
  publishedTemplate,
  resetWorkflowRows,
  runSql,
  saveDraft,
  sendWorkflow,
  setupWorkflowFixture,
  workflowOf,
  workflowsOf,
  writesNothing,
  type LeaderDetail,
} from "../helpers/workflow-fixture";

// TASK-139 (AC-10, AC-14, `KP-R1` to `KP-R3`): what each person reads of a
// workflow template, in the list, the detail and a version.

const messages = [expect.any(String)] as string[];
let people: CoordinationApiFixture;
beforeAll(async () => {
  people = await setupWorkflowFixture();
}, 60_000);
beforeEach(resetWorkflowRows);

const namesOf = async (member: CoordinationApiMember, query = "") => (await workflowsOf(member, query)).items.map(({ name }) => name);
async function rawOf(member: CoordinationApiMember, path: string): Promise<string> {
  const response = await sendWorkflow(member, "GET", path);
  expect(response.status).toBe(200);
  return response.text();
}

describe("the list", () => {
  it("holds for each person the templates they read, by the name they see", async () => {
    const { owner, deliveryDirector, designCto, deliveryStaff, designStaff, dualStaff, opsStaff } = people;
    await publishedTemplate(deliveryDirector, DELIVERY, "B delivery");
    await createTemplate(deliveryDirector, DELIVERY, "a delivery draft");
    await publishedTemplate(designCto, DESIGN, "C design");
    await publishedTemplate(owner, ORGANIZATION, "D company");
    await createTemplate(owner, ORGANIZATION, "E company draft");
    const all = ["a delivery draft", "B delivery", "C design", "D company", "E company draft"];
    for (const [member, names] of [
      [owner, all],
      [deliveryDirector, all.filter((name) => name !== "C design")],
      [designCto, ["C design", "D company", "E company draft"]],
      [deliveryStaff, ["B delivery", "D company"]],
      [designStaff, ["C design", "D company"]],
      [dualStaff, ["B delivery", "C design", "D company"]],
      [opsStaff, ["D company"]],
    ] as const) {
      expect(await namesOf(member), member.userId).toEqual(names);
    }
    expect(await namesOf(owner, "?scopeType=organization")).toEqual(["D company", "E company draft"]);
    expect(await namesOf(dualStaff, "?scopeType=team")).toEqual(["B delivery", "C design"]);
    expect(await namesOf(dualStaff, `?scopeType=team&teamId=${COORD_TEAMS.design}`)).toEqual(["C design"]);
    expect(await namesOf(owner, "?q=%20DELIVERY%20")).toEqual(["a delivery draft", "B delivery"]);
    expect(await namesOf(owner, "?q=%25")).toEqual([]);
    // A hidden and an absent team give the same bytes.
    const empty = await rawOf(deliveryStaff, `${WORKFLOWS}?scopeType=team&teamId=absent`);
    expect(JSON.parse(empty)).toEqual({ ok: true, items: [], nextCursor: null });
    expect(await rawOf(deliveryStaff, `${WORKFLOWS}?scopeType=team&teamId=${COORD_TEAMS.design}`)).toBe(empty);
  });

  it("gives a leader the draft and others the published version", async () => {
    const template = await publishedTemplate(people.deliveryDirector, DELIVERY, "Shown", [draftStep("a"), draftStep("b")]);
    const changed = await saveDraft(people.deliveryDirector, template, { name: "Next", draftSteps: [draftStep("a")] });
    const published = { version: 1, publishedAt: template.published?.publishedAt };
    const shared = { id: template.id, scope: template.scope, archivedAt: null, canStart: true, published };
    expect((await workflowsOf(people.deliveryDirector)).items).toEqual([
      { ...shared, access: "draft", name: "Next", stepCount: 1, unpublishedChanges: true, updatedAt: changed.updatedAt },
    ]);
    expect((await workflowsOf(people.deliveryStaff)).items).toEqual([{ ...shared, access: "published", name: "Shown", stepCount: 2 }]);
  });

  it("leaves archived templates out unless they are asked for", async () => {
    const template = await archiveTemplate(people.owner, await publishedTemplate(people.owner, DELIVERY, "Old"));
    for (const member of [people.owner, people.deliveryStaff]) {
      expect(await namesOf(member)).toEqual([]);
      expect((await workflowsOf(member, "?archived=include")).items).toMatchObject([{ name: "Old", archivedAt: template.archivedAt, canStart: false }]);
    }
  });

  it("pages without gap or repetition, with equal names and names whose key is longer than a cursor", async () => {
    // The comparison key of this character has four, so these names differ far behind the 120 that a cursor carries.
    const long = "\u3300".repeat(119);
    for (const name of ["Same", "same", "SAME", `${long}b`, `${long}a`, long]) {
      await publishedTemplate(people.owner, ORGANIZATION, name);
    }
    const whole = (await workflowsOf(people.opsStaff)).items.map(({ id }) => id);
    expect(whole).toHaveLength(6);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await workflowsOf(people.opsStaff, `?limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      paged.push(...page.items.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(whole);
  }, 30_000);

  it("gives nothing to an old cursor after the team was left, and refuses the cursor of another query or person", async () => {
    for (const name of ["One", "Three", "Two"]) await publishedTemplate(people.owner, DELIVERY, name);
    const { nextCursor } = await workflowsOf(people.dualStaff, "?limit=1");
    const next = (query = "") => `${WORKFLOWS}?limit=1&cursor=${encodeURIComponent(nextCursor ?? "")}${query}`;
    const refusal = { fieldErrors: { cursor: messages } };
    await expectApiError(await sendWorkflow(people.dualStaff, "GET", next("&archived=include")), 422, "VALIDATION_FAILED", refusal);
    await expectApiError(await sendWorkflow(people.deliveryStaff, "GET", next()), 422, "VALIDATION_FAILED", refusal);
    expect(JSON.parse(await rawOf(people.dualStaff, next()))).toMatchObject({ items: [{ name: "Three" }] });
    await removeTeamMembership(COORD_TEAMS.delivery, COORD_USERS.dualStaff);
    expect(JSON.parse(await rawOf(people.dualStaff, next()))).toEqual({ ok: true, items: [], nextCursor: null });
  });

  it.each([{}, { archived: "include" }, { scopeType: "organization" }] as const)("finds the templates of %j by the scope index", async (query) => {
    let plan: string[] = [];
    const DB = {
      prepare: (text: string) => env.DB.prepare(`EXPLAIN QUERY PLAN ${text}`),
      batch: async (statements: D1PreparedStatement[]) => {
        const results = await env.DB.batch<{ detail: string }>(statements);
        plan = (results[1]?.results ?? []).map(({ detail }) => detail);
        return results.map((result) => ({ ...result, results: [] }));
      },
    } as unknown as D1Database;
    expect(await listWorkflows(DB, people.owner.userId, query, { after: null, fetchLimit: 26 })).toEqual([]);
    const seek = `(scope_type=?${"archived" in query ? "" : " AND archived_at=?"})`;
    expect(plan.filter((detail) => /^(?:SCAN|SEARCH) template\b/.test(detail)), plan.join("\n")).toEqual([
      `SEARCH template USING INDEX workflow_scope_type_archived_at_name_normalized_idx ${seek}`,
    ]);
  });

  it("refuses a wrong query", async () => {
    for (const [query, field] of [
      ["scopeType=project", "scopeType"],
      [`teamId=${COORD_TEAMS.design}`, "teamId"],
      ["archived=yes", "archived"],
      [`q=${"x".repeat(121)}`, "q"],
      ["limit=0", "limit"],
    ]) {
      await expectApiError(await sendWorkflow(people.owner, "GET", `${WORKFLOWS}?${query}`), 422, "VALIDATION_FAILED", {
        fieldErrors: { [field as string]: messages },
      });
    }
    await expectApiError(await sendWorkflow(people.owner, "GET", `${WORKFLOWS}?unknown=1`), 422, "VALIDATION_FAILED");
  });
});

describe("a draft that moved on", () => {
  it("shows Staff no byte of it, finds nothing for them, and neither list nor order changes", async () => {
    const leader = people.deliveryDirector;
    const template = await publishedTemplate(leader, DELIVERY, "Middle");
    await publishedTemplate(leader, DELIVERY, "Alpha");
    await publishedTemplate(leader, DELIVERY, "Omega");
    const paths = [WORKFLOWS, `${WORKFLOWS}?limit=2`, `${WORKFLOWS}/${template.id}`, `${WORKFLOWS}/${template.id}/versions/1`];
    const readAll = () => Promise.all(paths.map((path) => rawOf(people.deliveryStaff, path)));
    const before = await readAll();
    const step = draftStep("zebra-key", { title: "zebra title", instructions: "zebra text", checklist: [{ key: "zebra", label: "zebra item" }] });
    await saveDraft(leader, template, { name: "Zebra name", description: "zebra description", draftSteps: [step, draftStep("more")] });
    expect(await readAll()).toEqual(before);
    expect(before.join("").toLowerCase()).not.toContain("zebra");
    expect(before.join("")).not.toMatch(/unpublishedChanges|updatedAt|"draft"/);
    expect(await namesOf(people.deliveryStaff, "?q=zebra")).toEqual([]);
    expect(await namesOf(people.deliveryStaff, "?q=middle")).toEqual(["Middle"]);
    // The cursor stands on the published name too.
    const { items, nextCursor } = await workflowsOf(people.deliveryStaff, "?limit=2");
    expect(items.map(({ name }) => name)).toEqual(["Alpha", "Middle"]);
    expect(await namesOf(people.deliveryStaff, `?limit=2&cursor=${encodeURIComponent(nextCursor ?? "")}`)).toEqual(["Omega"]);
    // The leader finds and orders by the draft.
    expect(await namesOf(leader)).toEqual(["Alpha", "Omega", "Zebra name"]);
    expect(await namesOf(leader, "?q=zebra")).toEqual(["Zebra name"]);
    expect(await namesOf(leader, "?q=middle")).toEqual([]);
  });

  it("is hidden from a leader from the moment they are Staff", async () => {
    const template = await saveDraft(people.deliveryDirector, await publishedTemplate(people.deliveryDirector, DELIVERY, "Was mine"), {
      name: "Draft name",
    });
    expect(await workflowOf(people.deliveryDirector, template.id)).toMatchObject({ access: "draft", draft: { name: "Draft name" } });
    await setMemberRole(COORD_USERS.deliveryDirector, "staff");
    const staff = await workflowOf(people.deliveryDirector, template.id);
    expect(staff).toEqual(await workflowOf(people.deliveryStaff, template.id));
    expect(staff).toMatchObject({ access: "published", published: { name: "Was mine" } });
  });
});

describe("the detail", () => {
  it("lists the newest 50 versions, and an older one is read by its number", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "Many");
    const last = WORKFLOW_VERSIONS_LISTED_MAX + 2;
    await env.DB.batch(
      Array.from({ length: last - 1 }, (_, index) => index + 2).flatMap((version) => [
        env.DB.prepare(
          `INSERT INTO workflow_version (workflow_id, version, name, name_normalized, change_note, step_count, published_by_user_id)
           VALUES (?, ?, 'Many', 'many', 'Planted', 1, ?)`,
        ).bind(template.id, version, people.owner.userId),
        env.DB.prepare(
          `INSERT INTO workflow_version_step (id, workflow_id, version, position, step_key, title, instructions, evidence_rule)
           VALUES (?, ?, ?, 1, 'first', ?, 'Do it', 'none')`,
        ).bind(`planted-${version}`, template.id, version, `Step of ${version}`),
      ]),
    );
    await runSql("UPDATE workflow SET latest_version = ? WHERE id = ?", last, template.id);
    const detail = await workflowOf(people.deliveryStaff, template.id);
    expect(detail.versions.map(({ version }) => version)).toEqual(Array.from({ length: WORKFLOW_VERSIONS_LISTED_MAX }, (_, index) => last - index));
    expect(detail.published?.steps.map(({ title }) => title)).toEqual([`Step of ${last}`]);
    expect(JSON.parse(await rawOf(people.deliveryStaff, `${WORKFLOWS}/${template.id}/versions/1`))).toMatchObject({
      version: { version: 1, steps: [{ title: "Title first" }] },
    });
  });

  it("answers a version that is not there, or no number, like an absent template", async () => {
    const template = await publishedTemplate(people.owner, DELIVERY, "One version");
    const absent = comparable(await expectApiError(await sendWorkflow(people.owner, "GET", `${WORKFLOWS}/absent/versions/1`), 404, "NOT_FOUND"));
    for (const [member, path] of [
      ...["2", "0", "-1", "01", "1.0", "1e0", "x", "99999999999999999999"].map((number) => [people.owner, `${template.id}/versions/${number}`] as const),
      [people.owner, "absent"],
      [people.designStaff, `${template.id}/versions/1`],
      [people.designStaff, template.id],
    ] as const) {
      const answer = await sendWorkflow(member, "GET", `${WORKFLOWS}/${path}`);
      expect(comparable(await expectApiError(answer, 404, "NOT_FOUND")), path).toBe(absent);
    }
  });
});

describe("starting a run", () => {
  const starts = async (member: CoordinationApiMember, template: LeaderDetail) => {
    const { allowedActions } = await workflowOf(member, template.id);
    const item = (await workflowsOf(member)).items.find(({ id }) => id === template.id);
    expect(item?.canStart).toBe(allowedActions.start);
    return allowedActions.start;
  };

  it("needs a published template and, for one of the organization, a team or an open project the reader sees", async () => {
    const draft = await createTemplate(people.owner, ORGANIZATION, "Draft only");
    expect(await starts(people.owner, draft)).toBe(false);
    const template = await publishDraft(people.owner, await saveDraft(people.owner, draft, { draftSteps: [draftStep("a")] }));
    expect(await starts(people.opsStaff, template)).toBe(true);
    // A team alone is enough, without any open project.
    await runSql("UPDATE project SET lifecycle = 'completed' WHERE id = ?", COORD_PROJECTS.ops);
    expect(await starts(people.opsStaff, template)).toBe(true);
    await runSql("UPDATE project SET lifecycle = 'active' WHERE id = ?", COORD_PROJECTS.ops);
    // Without a team they read nothing but the organization, whose runs a leader starts.
    await removeTeamMembership(COORD_TEAMS.ops, COORD_USERS.opsStaff);
    expect(await starts(people.opsStaff, template)).toBe(false);
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.opsStaff, COORD_PROJECTS.archive);
    expect(await starts(people.opsStaff, template)).toBe(false);
    await runSql("UPDATE project SET owner_user_id = ? WHERE id = ?", COORD_USERS.opsStaff, COORD_PROJECTS.ops);
    expect(await starts(people.opsStaff, template)).toBe(true);
    for (const lifecycle of ["completed", "canceled"]) {
      await runSql("UPDATE project SET lifecycle = ? WHERE id = ?", lifecycle, COORD_PROJECTS.ops);
      expect(await starts(people.opsStaff, template), lifecycle).toBe(false);
    }
    await runSql("UPDATE project SET owner_user_id = ? WHERE owner_user_id = ?", people.owner.userId, COORD_USERS.opsStaff);
    await setMemberRole(COORD_USERS.opsStaff, "cto");
    expect(await starts(people.opsStaff, template)).toBe(true);
  });

  it("offers a team template to its team, although a project may be the only scope that is open", async () => {
    const template = await publishedTemplate(people.deliveryDirector, DELIVERY, "Team only");
    expect(await starts(people.deliveryStaff, template)).toBe(true);
    expect(await starts(people.owner, template)).toBe(true);
    await expectApiError(await sendWorkflow(people.designStaff, "GET", `${WORKFLOWS}/${template.id}`), 404, "NOT_FOUND");
    const archived = await archiveTemplate(people.deliveryDirector, template);
    expect((await workflowOf(people.deliveryStaff, archived.id)).allowedActions.start).toBe(false);
  });
});

it("answers the neutral 404 to everybody while the module is off, before the request, its key or its receipt is read", async () => {
  const { owner } = people;
  const absent = comparable(await expectApiError(await sendWorkflow(owner, "GET", `${WORKFLOWS}/absent`), 404, "NOT_FOUND"));
  // Every command once with a receipt, so that a retry has a first result.
  const sent: { method: "POST" | "PATCH"; path: string; body: object; key: string }[] = [];
  const send = async (method: "POST" | "PATCH", path: string, body: object, status = 200) => {
    const key = `module-off-${sent.length}`;
    sent.push({ method, path, body, key });
    return (await committed(await sendWorkflow(owner, method, path, body, { key }), status)).workflow as LeaderDetail;
  };
  let template = await send("POST", WORKFLOWS, { scope: DELIVERY, name: "Switched off" }, 201);
  const path = `${WORKFLOWS}/${template.id}`;
  template = await send("PATCH", path, { draftSteps: [draftStep("a")], expectedVersion: template.version });
  for (const action of ["publish", "archive", "unarchive"]) {
    template = await send("POST", `${path}/${action}`, { expectedVersion: template.version });
  }
  await runSql("UPDATE workspace_module SET enabled = 0 WHERE id = 'workflows'");
  await writesNothing(async () => {
    const answers: Response[] = [];
    for (const { method, path: url, body, key } of sent) {
      answers.push(
        await sendWorkflow(owner, method, url, body, { key }),
        await sendWorkflow(owner, method, url, body, { key: null }),
        await sendWorkflow(owner, method, url, {}),
      );
    }
    for (const url of [`${WORKFLOWS}?unknown=1`, WORKFLOWS, path, `${path}/versions/1`]) answers.push(await sendWorkflow(owner, "GET", url));
    for (const answer of answers) expect(comparable(await expectApiError(answer, 404, "NOT_FOUND"))).toBe(absent);
  });
});
