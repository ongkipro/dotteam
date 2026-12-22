import {
  PROJECT_REJECTION_REASONS,
  projectTeamsRequestSchema,
  type ProjectDetail,
} from "@dotteam/shared/contracts/projects";
import { and, eq, inArray } from "drizzle-orm";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedChildStatement } from "../../db/guarded-columns";
import type { GuardedRootCondition } from "../../db/guarded-root-conditions";
import { member, team, teamMembership } from "../../db/schema";
import {
  prepareGuardedMutation,
  type GuardedMutationCommand,
  type GuardedMutationResult,
} from "../guarded-mutation";
import { loadActorScope, type ActorScope } from "../permissions/actor-scope";
import {
  FORBIDDEN,
  NOT_FOUND,
  VERSION_CONFLICT,
  guardFieldErrors,
  invalid,
  isPathId,
  parsePlanRequest,
  planGuardFailure,
  rejected,
  settlePlanCommand,
  type PlanCommandBase,
  type PlanOutcome,
  type PreparedPlanCommand,
} from "./plan-command";
import { isProjectPlanLeader, loadPlanProject, projectAcceptsPlanWrites } from "./plan-project";
import { findProject } from "./project-read";

// Project team sharing (`PUT /api/v1/projects/:projectId/teams`, TASK-081,
// `B03-L2-02`, DEC-020): the full next list of participating teams. The
// `owner` adds or removes any team; a Director/CTO who leads the project may
// add or remove only teams they belong to, so every team in the symmetric
// difference of the current and next lists must be theirs (403), and teams
// they do not belong to stay untouched. 422: a `completed`/`canceled`
// project (`PROJECT_CLOSED`), an empty or unchanged list, an unknown team, or
// a next list that leaves a non-`owner` accountable owner outside every
// participating team. One guarded project update inserts and deletes the
// `project_team` rows with audit, receipt and outbox, and decides in SQL:
// `actor_sees_project` (404), `eligible_project_owner_of_row` for the actor
// and `actor_in_teams` over the delta (403), `project_owner_in_teams` over the
// next list and `project_accepts_task_writes` (422).

export const PROJECT_TEAMS_OPERATION = "project.teams_changed";

export const TEAMS_UNCHANGED_MESSAGE = "Add or remove at least one team.";
export const TEAM_UNKNOWN_MESSAGE = "Choose existing teams.";
export const OWNER_OUTSIDE_TEAMS_MESSAGE =
  "The accountable owner must stay in at least one participating team.";

export interface ProjectTeamsCommand extends PlanCommandBase {
  projectId: string;
}

/** `project` is `null` after a committed self-unshare that hid the project from the caller. */
export type ProjectTeamsOutcome = PlanOutcome<{ project: ProjectDetail | null }>;

/** The guarded project update for the next team list; `delta` is never empty. */
export function buildProjectTeamsCommand(input: {
  actorId: string;
  transport: PlanCommandBase["transport"];
  idempotencyKey: string;
  projectId: string;
  expectedVersion: number;
  added: readonly string[];
  removed: readonly string[];
  nextTeamIds: readonly string[];
}): GuardedMutationCommand<"project"> {
  const children: GuardedChildStatement<"project">[] = [
    ...input.removed.map(
      (teamId): GuardedChildStatement<"project"> => ({ kind: "delete", table: "project_team", where: { team_id: teamId } }),
    ),
    ...input.added.map(
      (teamId): GuardedChildStatement<"project"> => ({ kind: "insert", table: "project_team", values: { team_id: teamId } }),
    ),
  ];
  const rootConditions: GuardedRootCondition[] = [
    { kind: "actor_sees_project" },
    { kind: "eligible_project_owner_of_row", userId: input.actorId },
    { kind: "actor_in_teams", teamIds: [...input.added, ...input.removed] },
    { kind: "project_owner_in_teams", teamIds: input.nextTeamIds },
    { kind: "project_accepts_task_writes" },
  ];
  return {
    actorId: input.actorId,
    transport: input.transport,
    idempotencyKey: input.idempotencyKey,
    operation: PROJECT_TEAMS_OPERATION,
    resourceTable: "project",
    resourceId: input.projectId,
    expectedVersion: input.expectedVersion,
    changes: {},
    children,
    rootConditions,
    requestPayload: { projectId: input.projectId, teamIds: [...input.nextTeamIds].sort(), expectedVersion: input.expectedVersion },
  };
}

async function settle(
  db: DotteamDb,
  scope: ActorScope,
  projectId: string,
  result: GuardedMutationResult,
): Promise<ProjectTeamsOutcome> {
  if (!result.ok) {
    return planGuardFailure(
      result,
      {
        eligible_project_owner_of_row: FORBIDDEN,
        actor_in_teams: FORBIDDEN,
        project_owner_in_teams: invalid({ teamIds: [OWNER_OUTSIDE_TEAMS_MESSAGE] }),
        project_accepts_task_writes: rejected(PROJECT_REJECTION_REASONS.projectClosed),
      },
      (errors) => guardFieldErrors(errors, {}, "teamIds"),
    );
  }
  const current = await findProject(db, scope, projectId);
  // A committed self-unshare (`B03-L2-02`): the leader removed their own last
  // participating team, so the applied write answers 200 without the project.
  // A replay starts from `loadPlanProject` and is 404 like any hidden project.
  if (current === null && result.replayed) {
    return NOT_FOUND;
  }
  return {
    ok: true,
    replayed: result.replayed,
    project: current,
    version: result.result.version,
    mutationId: result.result.mutationId,
  };
}

/** Whether the accountable owner stays eligible with the next teams (the SQL `project_owner_in_teams` rule). */
async function ownerStaysInTeams(db: DotteamDb, ownerUserId: string, nextTeamIds: readonly string[]): Promise<boolean> {
  const [owners, memberships] = await db.batch([
    db
      .select({ role: member.role, status: member.status })
      .from(member)
      .where(eq(member.userId, ownerUserId))
      .limit(1),
    db
      .select({ teamId: teamMembership.teamId })
      .from(teamMembership)
      .where(and(eq(teamMembership.userId, ownerUserId), inArray(teamMembership.teamId, [...nextTeamIds]))),
  ]);
  return owners[0]?.role === "owner" || (owners[0]?.status === "active" && memberships.length > 0);
}

/** Checks of `PUT /api/v1/projects/:projectId/teams`; `ready` runs the single guarded write. */
export async function prepareProjectTeams(
  d1: D1Database,
  command: ProjectTeamsCommand,
): Promise<PreparedPlanCommand<ProjectTeamsOutcome>> {
  const decided = (outcome: ProjectTeamsOutcome) => ({ status: "resolved", outcome }) as const;
  const db = createDb(d1);
  const scope = await loadActorScope(db, command.actorId);
  if (scope === null) {
    return decided(FORBIDDEN);
  }
  const project = isPathId(command.projectId) ? await loadPlanProject(db, scope, command.projectId) : null;
  if (project === null) {
    return decided(NOT_FOUND);
  }
  if (!isProjectPlanLeader(scope, project.teamIds)) {
    return decided(FORBIDDEN);
  }
  const parsed = parsePlanRequest(command, projectTeamsRequestSchema);
  if (!parsed.ok) {
    return decided(parsed.outcome);
  }
  const { idempotencyKey, request } = parsed;
  if (request.expectedVersion > project.version) {
    return decided(VERSION_CONFLICT);
  }
  const next = [...request.teamIds].sort();
  const added = next.filter((teamId) => !project.teamIds.includes(teamId));
  const removed = project.teamIds.filter((teamId) => !next.includes(teamId));
  const guarded = buildProjectTeamsCommand({
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    projectId: project.id,
    expectedVersion: request.expectedVersion,
    // At an older version the delta is unknown; the guard replays or answers 409.
    added: added.length + removed.length > 0 ? added : next,
    removed,
    nextTeamIds: next,
  });
  const ready: PreparedPlanCommand<ProjectTeamsOutcome> = {
    status: "ready",
    commit: async () => {
      const prepared = await prepareGuardedMutation(d1, guarded);
      return settle(db, scope, project.id, prepared.status === "resolved" ? prepared.result : await prepared.commit());
    },
  };
  if (request.expectedVersion < project.version) {
    return ready;
  }
  if (!projectAcceptsPlanWrites(project.lifecycle)) {
    return decided(rejected(PROJECT_REJECTION_REASONS.projectClosed));
  }
  if (added.length + removed.length === 0) {
    return decided(invalid({ teamIds: [TEAMS_UNCHANGED_MESSAGE] }));
  }
  if (scope.role !== "owner" && ![...added, ...removed].every((teamId) => scope.teamIds.includes(teamId))) {
    return decided(FORBIDDEN);
  }
  const known = added.length === 0 ? [] : await db.select({ id: team.id }).from(team).where(inArray(team.id, added));
  if (known.length !== added.length) {
    return decided(invalid({ teamIds: [TEAM_UNKNOWN_MESSAGE] }));
  }
  if (!(await ownerStaysInTeams(db, project.ownerUserId, next))) {
    return decided(invalid({ teamIds: [OWNER_OUTSIDE_TEAMS_MESSAGE] }));
  }
  return ready;
}

/** `PUT /api/v1/projects/:projectId/teams`. */
export async function changeProjectTeams(d1: D1Database, command: ProjectTeamsCommand): Promise<ProjectTeamsOutcome> {
  return settlePlanCommand(await prepareProjectTeams(d1, command));
}
