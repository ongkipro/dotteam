import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  renderGuardedRootCondition,
  type GuardedConditionSubject,
  type GuardedRootCondition,
} from "../../src/db/guarded-root-conditions";
import { PROJECT_LIFECYCLES } from "@dotteam/shared/contracts/projects";
import { loadActorScope } from "../../src/lib/permissions/actor-scope";
import { clientJourneyRights } from "../../src/lib/permissions/project-authority";
import { resetClientJourneyTables } from "../helpers/db-client-journey-reset";
import { resetDomainTables } from "../helpers/db-domain-reset";
import { conditionHolds } from "../helpers/db-mutation-coordination-fixture";
import { PERM_PROJECTS, PERM_USERS, findVisibleProject, permDb, seedPermFixture } from "../helpers/perm-fixture";

// TASK-097 parity (`B04-L2-01`): the write-time conditions of the guard agree
// with the `clientJourneyRights()` flags the API and UI read, for every
// fixture user, visible or hidden project and project state, so an offered
// action is never refused and a hidden one never written.

beforeEach(async () => {
  await resetClientJourneyTables();
  await resetDomainTables();
  await seedPermFixture();
});

type Kinds = readonly ("client_journey_leader" | "project_owner_approval_satisfied" | "project_not_archived" | "project_archived" | "project_closed")[];

/** The conditions TASK-100 and TASK-101 put on each right's write. */
const KINDS_BY_RIGHT = {
  view: ["client_journey_leader"],
  editDraft: ["client_journey_leader", "project_not_archived"],
  publish: ["client_journey_leader", "project_owner_approval_satisfied", "project_not_archived"],
  manageLinks: ["client_journey_leader"],
  archive: ["client_journey_leader", "project_not_archived", "project_closed"],
  unarchive: ["client_journey_leader", "project_archived"],
} as const satisfies Record<keyof ReturnType<typeof clientJourneyRights>, Kinds>;

const RIGHTS = Object.keys(KINDS_BY_RIGHT) as (keyof typeof KINDS_BY_RIGHT)[];

async function guardAllows(kinds: Kinds, userId: string, projectId: string): Promise<boolean> {
  const subject: GuardedConditionSubject = { table: "project", rowId: projectId };
  const results = await Promise.all(
    kinds.map((kind) => conditionHolds(renderGuardedRootCondition({ kind } satisfies GuardedRootCondition, userId, subject))),
  );
  return results.every(Boolean);
}

describe("guard conditions and clientJourneyRights()", () => {
  const states = PROJECT_LIFECYCLES.flatMap((lifecycle) =>
    [false, true].flatMap((requiresOwnerApproval) =>
      [null, "2026-12-21T03:00:00Z"].map((archivedAt) => ({ lifecycle, requiresOwnerApproval, archivedAt })),
    ),
  );

  it.each(states)("agree on $lifecycle, strategic $requiresOwnerApproval, archived at $archivedAt", async (state) => {
    await env.DB.prepare(
      "UPDATE project SET lifecycle = ?, requires_owner_approval = ?, archived_at = ?, archived_by_user_id = ?",
    )
      .bind(
        state.lifecycle,
        state.requiresOwnerApproval ? 1 : 0,
        state.archivedAt,
        state.archivedAt === null ? null : PERM_USERS.owner,
      )
      .run();
    for (const userId of Object.values(PERM_USERS)) {
      const scope = await loadActorScope(permDb(), userId);
      for (const projectId of Object.values(PERM_PROJECTS)) {
        // A suspended member has no scope; a hidden project is a 404 before any right.
        const visible = (await findVisibleProject(scope, projectId)) !== null;
        const rights = scope === null || !visible ? null : clientJourneyRights(scope, state);
        for (const right of RIGHTS) {
          expect(await guardAllows(KINDS_BY_RIGHT[right], userId, projectId), `${userId} ${projectId} ${right}`).toBe(
            rights?.[right] ?? false,
          );
        }
      }
    }
  });
});
