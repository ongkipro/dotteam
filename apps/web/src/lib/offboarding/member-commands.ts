import {
  MEMBER_ADMIN_REASONS,
  MEMBER_OWNED_PROJECTS_MAX,
  changeMemberRoleRequestSchema,
  reinstateMemberRequestSchema,
  removeMemberRequestSchema,
  suspendMemberRequestSchema,
  type ChangeMemberRoleRequest,
  type MemberCommandResponse,
  type ProjectTransfer,
  type RemoveMemberRequest,
} from "@dotteam/shared/contracts/member-admin";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import type { z } from "zod";
import { createDb, type DotteamDb } from "../../db/client";
import type { GuardedChildStatement, GuardedMutationChanges } from "../../db/guarded-columns";
import {
  prepareGuardedComposite,
  type AnyGuardedUpdateCommandStep,
  type GuardedMutationResult,
  type GuardedUpdateCommandStep,
} from "../guarded-mutation";
import {
  findMemberTarget,
  findOwnerMemberItem,
  findProjectStates,
  listFlaggedOwnedProjects,
  listOwnedOpenProjects,
  type MemberTarget,
} from "./member-admin-read";
import {
  idempotencyConflict,
  invalid,
  isPathId,
  parseOwnerCommand,
  type MemberAdminFailure,
  type OwnerCommandInput,
} from "./member-admin-request";
import { ownerIneligibilityMessage, ownerTransferStep } from "./owner-reassignment";

// Owner-only member commands (TASK-051, `identity.offboarding`, AC-02,
// DEC-004, DEC-020, docs/spec/09 Batch 01 rules): role change, suspension,
// reinstatement and removal of a member addressed by user id. Each command is
// one TASK-036 guarded composite: the `member` row first, then one step per
// affected project, with audit, receipt and outbox, all or nothing.
//
// - Suspend: `suspended`; the member's `session` rows and pending reset rows
//   in `verification` are deleted in the same batch (gated on the member
//   stamp); every open project the member owns gets `needs_owner = 1` and an
//   `active` one moves to `on_hold`.
// - Reinstate: `active`; `needs_owner` is cleared where the member still
//   owns the project; the lifecycle stays.
// - Remove (terminal): `removed`; sessions, reset rows and team memberships
//   are deleted; one eligible transfer per open owned project, closed ones
//   keep their historical owner.
// - Role change: among Director, CTO and Staff; a demotion to Staff transfers
//   every open owned project like a removal.
//
// The `owner` membership is never a target (404, break-glass stays CLI) and
// invitations are untouched. Order of checks: the caller's current `owner`
// authority (403), key and body (422), a target that is absent or the `owner`
// (404), then the guard (inactive actor 403, idempotent replay or payload
// conflict over the caller's request), a stale membership (409), the state
// transition (422 `TRANSITION_REJECTED`) and the transfers (422). The member
// step's `owns_only_listed_projects` condition and each transfer's
// `eligible_project_owner_of_row` condition run again inside the batch, so a
// project created for or reassigned to the member, or a new owner who lost
// eligibility after the pre-check, rolls the whole command back.

export const MEMBER_OPERATIONS = {
  roleChanged: "member.role_changed",
  suspended: "member.suspended",
  reinstated: "member.reinstated",
  removed: "member.removed",
} as const;

type MemberOperation = (typeof MEMBER_OPERATIONS)[keyof typeof MEMBER_OPERATIONS];

export const ROLE_UNCHANGED_MESSAGE = "The member already has this role.";
export const TRANSFERS_NOT_EXPECTED_MESSAGE = "Only a demotion to Staff transfers projects.";
export const TRANSFER_UNKNOWN_PROJECT_MESSAGE = "Transfer only open projects this member owns.";
export const TRANSFER_TO_TARGET_MESSAGE = "Choose a new owner other than this member.";
export const TOO_MANY_OWNED_PROJECTS_MESSAGE = `This member owns more than ${MEMBER_OWNED_PROJECTS_MAX} open projects. Reassign some through the project owner change first.`;
/** How many project names a transfer refusal lists before "and N more". */
export const TRANSFER_REFUSAL_NAMED_PROJECTS = 10;

/** The refusal naming the open projects that still need a new owner. */
export function transferRequiredMessage(projectNames: readonly string[]): string {
  const named = projectNames.slice(0, TRANSFER_REFUSAL_NAMED_PROJECTS);
  const more = projectNames.length - named.length;
  const list = more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
  return projectNames.length === 0
    ? "Choose a new owner for every open project this member owns."
    : `Choose a new owner for every open project this member owns: ${list}.`;
}

export interface MemberCommand extends OwnerCommandInput {
  /** The member's user id (the directory `id`), from the path. */
  userId: string;
}

export type MemberCommandOutcome =
  | ({ ok: true; replayed: boolean } & Omit<MemberCommandResponse, "ok">)
  | MemberAdminFailure;

const transitionRejected = (reason: string): MemberAdminFailure => ({
  ok: false,
  code: "TRANSITION_REJECTED",
  reason,
});

const tooManyOwnedProjects = (field: string): MemberAdminFailure =>
  invalid({ [field]: [TOO_MANY_OWNED_PROJECTS_MESSAGE] }, MEMBER_ADMIN_REASONS.tooManyOwnedProjects);

/** Either the composite steps (member step first) or a refusal decided after the receipt check. */
type MemberPlan = { ok: true; steps: AnyGuardedUpdateCommandStep[] } | { ok: false; outcome: MemberAdminFailure };

interface MemberCommandSpec<Request extends { expectedVersion: number }> {
  operation: MemberOperation;
  schema: z.ZodType<Request>;
  /** Sorts caller lists so the same request in another order digests the same. */
  normalize?: (request: Request) => Request;
  memberChanges: (request: Request) => GuardedMutationChanges<"member">;
  auditReason?: (request: Request) => string;
  plan: (db: DotteamDb, target: MemberTarget, request: Request) => Promise<MemberPlan>;
  /** How an in-batch `owns_only_listed_projects` failure is answered. */
  ownedProjectsChanged: (db: DotteamDb, target: MemberTarget, request: Request) => Promise<MemberAdminFailure>;
}

function memberStep(
  target: MemberTarget,
  expectedVersion: number,
  changes: GuardedMutationChanges<"member">,
  extra: Pick<GuardedUpdateCommandStep<"member">, "children" | "rootConditions"> = {},
): GuardedUpdateCommandStep<"member"> {
  return { resourceTable: "member", resourceId: target.memberId, expectedVersion, changes, ...extra };
}

/** Deletes every session and pending reset row of the member's user and revokes every active token, gated on the member stamp. */
const REVOKE_ACCESS_CHILDREN: readonly GuardedChildStatement<"member">[] = [
  { kind: "delete", table: "session", where: {} },
  { kind: "delete", table: "verification", where: {} },
  { kind: "update", table: "personal_access_token" },
];

const sortTransfers = (transfers: readonly ProjectTransfer[]): ProjectTransfer[] =>
  transfers.toSorted((left, right) => (left.projectId < right.projectId ? -1 : left.projectId > right.projectId ? 1 : 0));

async function runMemberCommand<Request extends { expectedVersion: number }>(
  d1: D1Database,
  command: MemberCommand,
  spec: MemberCommandSpec<Request>,
): Promise<MemberCommandOutcome> {
  const parsed = await parseOwnerCommand(d1, command, spec.schema);
  if (!parsed.ok) {
    return parsed.outcome;
  }
  if (!isPathId(command.userId)) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const db = createDb(d1);
  const target = await findMemberTarget(db, command.userId);
  if (target === null || target.role === "owner") {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { scope, idempotencyKey } = parsed;
  const request = spec.normalize ? spec.normalize(parsed.request) : parsed.request;
  const planned = await spec.plan(db, target, request);
  // A refused plan still runs the guard's pre-check with the bare member
  // step, so a retry of a committed command replays instead of being refused
  // for the state it produced.
  const steps = planned.ok
    ? planned.steps
    : [memberStep(target, request.expectedVersion, spec.memberChanges(request))];
  const prepared = await prepareGuardedComposite(d1, {
    actorId: scope.userId,
    transport: command.transport,
    idempotencyKey,
    operation: spec.operation,
    steps,
    requestPayload: { targetUserId: command.userId, request },
    auditReason: spec.auditReason?.(request),
  });
  const settle = (result: GuardedMutationResult) => settleMemberCommand(db, target, request, spec, steps, result);
  if (prepared.status === "resolved") {
    return settle(prepared.result);
  }
  if (target.version !== request.expectedVersion) {
    return { ok: false, code: "VERSION_CONFLICT" };
  }
  if (!planned.ok) {
    return planned.outcome;
  }
  return settle(await prepared.commit());
}

async function settleMemberCommand<Request extends { expectedVersion: number }>(
  db: DotteamDb,
  target: MemberTarget,
  request: Request,
  spec: MemberCommandSpec<Request>,
  steps: readonly AnyGuardedUpdateCommandStep[],
  result: GuardedMutationResult,
): Promise<MemberCommandOutcome> {
  if (!result.ok) {
    switch (result.code) {
      case "VALIDATION_FAILED":
        return invalid({ body: ["This change could not be applied. Reload and try again."] });
      case "FORBIDDEN":
      case "NOT_FOUND":
        return { ok: false, code: result.code };
      case "VERSION_CONFLICT":
        // Step 0 is the member; a later step is one of its projects.
        return result.stepIndex !== undefined && result.stepIndex > 0
          ? { ok: false, code: "VERSION_CONFLICT", reason: MEMBER_ADMIN_REASONS.ownedProjectsChanged }
          : { ok: false, code: "VERSION_CONFLICT" };
      case "IDEMPOTENCY_CONFLICT":
        return idempotencyConflict(result.reason);
      case "PRECONDITION_FAILED": {
        if (result.condition === "owns_only_listed_projects") {
          return spec.ownedProjectsChanged(db, target, request);
        }
        const step = result.stepIndex === undefined ? undefined : steps[result.stepIndex];
        if (result.condition !== "eligible_project_owner_of_row" || step?.resourceTable !== "project") {
          throw new Error(`member command got unexpected root condition ${result.condition}`);
        }
        const ownerUserId = String(step.changes.owner_user_id);
        const [project] = await findProjectStates(db, [step.resourceId]);
        const message = await ownerIneligibilityMessage(db, ownerUserId, step.resourceId);
        return invalid({ transfers: [`${project?.name ?? step.resourceId}: ${message}`] });
      }
    }
  }
  const member: OwnerMemberDirectoryItem | null = await findOwnerMemberItem(db, target.userId);
  if (member === null) {
    return { ok: false, code: "NOT_FOUND" };
  }
  const { version, mutationId, steps: changed = [] } = result.result;
  return {
    ok: true,
    replayed: result.replayed,
    member,
    version,
    mutationId,
    projects: changed
      .filter((step) => step.resourceType === "project")
      .map((step) => ({ id: step.resourceId, version: step.version })),
  };
}

/**
 * Checks a removal's or demotion's transfers against the open projects the
 * member owns now: at most `MEMBER_OWNED_PROJECTS_MAX`, only those projects,
 * never to the member, and every one of them. Returns the transfer steps.
 */
async function planTransfers(
  db: DotteamDb,
  target: MemberTarget,
  transfers: readonly ProjectTransfer[],
): Promise<{ ok: true; steps: GuardedUpdateCommandStep<"project">[] } | { ok: false; outcome: MemberAdminFailure }> {
  const owned = await listOwnedOpenProjects(db, target.userId, MEMBER_OWNED_PROJECTS_MAX + 1);
  if (owned.length > MEMBER_OWNED_PROJECTS_MAX) {
    return { ok: false, outcome: tooManyOwnedProjects("transfers") };
  }
  const ownedIds = new Set(owned.map((project) => project.id));
  if (transfers.some((transfer) => !ownedIds.has(transfer.projectId))) {
    return { ok: false, outcome: invalid({ transfers: [TRANSFER_UNKNOWN_PROJECT_MESSAGE] }) };
  }
  if (transfers.some((transfer) => transfer.ownerUserId === target.userId)) {
    return { ok: false, outcome: invalid({ transfers: [TRANSFER_TO_TARGET_MESSAGE] }) };
  }
  const transferIds = new Set(transfers.map((transfer) => transfer.projectId));
  const missing = owned.filter((project) => !transferIds.has(project.id));
  if (missing.length > 0) {
    return {
      ok: false,
      outcome: invalid(
        { transfers: [transferRequiredMessage(missing.map((project) => project.name))] },
        MEMBER_ADMIN_REASONS.transferRequired,
      ),
    };
  }
  return {
    ok: true,
    steps: transfers.map((transfer) =>
      ownerTransferStep(transfer.projectId, transfer.expectedVersion, transfer.ownerUserId),
    ),
  };
}

/** The refusal after a project was created for or reassigned to the member during a removal or demotion. */
async function transferRequiredNow(
  db: DotteamDb,
  target: MemberTarget,
  transfers: readonly ProjectTransfer[],
): Promise<MemberAdminFailure> {
  const transferIds = new Set(transfers.map((transfer) => transfer.projectId));
  const owned = await listOwnedOpenProjects(db, target.userId, MEMBER_OWNED_PROJECTS_MAX + 1);
  const missing = owned.filter((project) => !transferIds.has(project.id)).map((project) => project.name);
  return invalid({ transfers: [transferRequiredMessage(missing)] }, MEMBER_ADMIN_REASONS.transferRequired);
}

const ownedProjectsChangedConflict = (): Promise<MemberAdminFailure> =>
  Promise.resolve({ ok: false, code: "VERSION_CONFLICT", reason: MEMBER_ADMIN_REASONS.ownedProjectsChanged });

/** `PUT /api/v1/members/:userId/role` with `{ role, expectedVersion, transfers? }`. */
export function changeMemberRole(d1: D1Database, command: MemberCommand): Promise<MemberCommandOutcome> {
  return runMemberCommand<ChangeMemberRoleRequest>(d1, command, {
    operation: MEMBER_OPERATIONS.roleChanged,
    schema: changeMemberRoleRequestSchema,
    normalize: (request) => ({ ...request, transfers: sortTransfers(request.transfers) }),
    memberChanges: (request) => ({ role: request.role }),
    plan: async (db, target, request) => {
      if (target.status === "removed") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberRemoved) };
      }
      if (target.status !== "active") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberNotActive) };
      }
      if (request.role === target.role) {
        return { ok: false, outcome: invalid({ role: [ROLE_UNCHANGED_MESSAGE] }) };
      }
      if (request.role !== "staff") {
        if (request.transfers.length > 0) {
          return { ok: false, outcome: invalid({ transfers: [TRANSFERS_NOT_EXPECTED_MESSAGE] }) };
        }
        return { ok: true, steps: [memberStep(target, request.expectedVersion, { role: request.role })] };
      }
      const transfers = await planTransfers(db, target, request.transfers);
      if (!transfers.ok) {
        return transfers;
      }
      return {
        ok: true,
        steps: [
          memberStep(target, request.expectedVersion, { role: request.role }, {
            rootConditions: [
              {
                kind: "owns_only_listed_projects",
                projectIds: request.transfers.map((transfer) => transfer.projectId),
              },
            ],
          }),
          ...transfers.steps,
        ],
      };
    },
    ownedProjectsChanged: (db, target, request) => transferRequiredNow(db, target, request.transfers),
  });
}

/** `POST /api/v1/members/:userId/suspend` with `{ reason, expectedVersion }`. */
export function suspendMember(d1: D1Database, command: MemberCommand): Promise<MemberCommandOutcome> {
  return runMemberCommand(d1, command, {
    operation: MEMBER_OPERATIONS.suspended,
    schema: suspendMemberRequestSchema,
    memberChanges: () => ({ status: "suspended" }),
    auditReason: (request) => request.reason,
    plan: async (db, target, request) => {
      if (target.status === "removed") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberRemoved) };
      }
      if (target.status !== "active") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberNotActive) };
      }
      const owned = await listOwnedOpenProjects(db, target.userId, MEMBER_OWNED_PROJECTS_MAX + 1);
      if (owned.length > MEMBER_OWNED_PROJECTS_MAX) {
        return { ok: false, outcome: tooManyOwnedProjects("body") };
      }
      return {
        ok: true,
        steps: [
          memberStep(target, request.expectedVersion, { status: "suspended" }, {
            children: REVOKE_ACCESS_CHILDREN,
            rootConditions: [
              { kind: "owns_only_listed_projects", projectIds: owned.map((project) => project.id) },
            ],
          }),
          ...owned.map(
            (project): GuardedUpdateCommandStep<"project"> => ({
              resourceTable: "project",
              resourceId: project.id,
              expectedVersion: project.version,
              changes: project.lifecycle === "active" ? { needs_owner: 1, lifecycle: "on_hold" } : { needs_owner: 1 },
            }),
          ),
        ],
      };
    },
    ownedProjectsChanged: ownedProjectsChangedConflict,
  });
}

/** `POST /api/v1/members/:userId/reinstate` with `{ expectedVersion }`. */
export function reinstateMember(d1: D1Database, command: MemberCommand): Promise<MemberCommandOutcome> {
  return runMemberCommand(d1, command, {
    operation: MEMBER_OPERATIONS.reinstated,
    schema: reinstateMemberRequestSchema,
    memberChanges: () => ({ status: "active" }),
    plan: async (db, target, request) => {
      if (target.status === "removed") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberRemoved) };
      }
      if (target.status !== "suspended") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberNotSuspended) };
      }
      const flagged = await listFlaggedOwnedProjects(db, target.userId, MEMBER_OWNED_PROJECTS_MAX + 1);
      if (flagged.length > MEMBER_OWNED_PROJECTS_MAX) {
        return { ok: false, outcome: tooManyOwnedProjects("body") };
      }
      return {
        ok: true,
        steps: [
          memberStep(target, request.expectedVersion, { status: "active" }),
          ...flagged.map(
            (project): GuardedUpdateCommandStep<"project"> => ({
              resourceTable: "project",
              resourceId: project.id,
              expectedVersion: project.version,
              changes: { needs_owner: 0 },
            }),
          ),
        ],
      };
    },
    ownedProjectsChanged: ownedProjectsChangedConflict,
  });
}

/** `POST /api/v1/members/:userId/remove` with `{ reason, expectedVersion, transfers }`. */
export function removeMember(d1: D1Database, command: MemberCommand): Promise<MemberCommandOutcome> {
  return runMemberCommand<RemoveMemberRequest>(d1, command, {
    operation: MEMBER_OPERATIONS.removed,
    schema: removeMemberRequestSchema,
    normalize: (request) => ({ ...request, transfers: sortTransfers(request.transfers) }),
    memberChanges: () => ({ status: "removed" }),
    auditReason: (request) => request.reason,
    plan: async (db, target, request) => {
      if (target.status === "removed") {
        return { ok: false, outcome: transitionRejected(MEMBER_ADMIN_REASONS.memberRemoved) };
      }
      const transfers = await planTransfers(db, target, request.transfers);
      if (!transfers.ok) {
        return transfers;
      }
      return {
        ok: true,
        steps: [
          memberStep(target, request.expectedVersion, { status: "removed" }, {
            children: [...REVOKE_ACCESS_CHILDREN, { kind: "delete", table: "team_membership", where: {} }],
            rootConditions: [
              {
                kind: "owns_only_listed_projects",
                projectIds: request.transfers.map((transfer) => transfer.projectId),
              },
            ],
          }),
          ...transfers.steps,
        ],
      };
    },
    ownedProjectsChanged: (db, target, request) => transferRequiredNow(db, target, request.transfers),
  });
}
