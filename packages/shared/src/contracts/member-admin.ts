// Shared member administration contract (`identity.offboarding`,
// `domain.project-ownership`, TASK-051): owner-only role change, suspension,
// reinstatement and removal of a member addressed by user id, the read of the
// open projects a member owns, and project owner reassignment (AC-02, AC-01,
// DEC-020, docs/spec/09 Batch 01 rules). Used by the Worker routes and the
// web client.
import { z } from "zod";
import { ownerMemberDirectoryItemSchema } from "./members";
import { projectDetailSchema, projectLifecycleSchema } from "./projects";

/** Upper bound for user and project ids (the guard's identifier limit). */
export const MEMBER_ADMIN_ID_MAX_LENGTH = 128;
export const MEMBER_ADMIN_REASON_MAX_LENGTH = 500;
/**
 * Open projects one member command can flag or transfer: one guarded
 * composite holds the member step plus at most this many project steps (the
 * guard's 50-step limit). A member who owns more is refused with
 * `TOO_MANY_OWNED_PROJECTS` until some are reassigned one by one.
 */
export const MEMBER_OWNED_PROJECTS_MAX = 49;

/** Roles a role change may set; the `owner` membership never changes through the API. */
export const ASSIGNABLE_MEMBER_ROLES = ["director", "cto", "staff"] as const;
export type AssignableMemberRole = (typeof ASSIGNABLE_MEMBER_ROLES)[number];

/** `reason` refinements of member administration refusals. */
export const MEMBER_ADMIN_REASONS = {
  /** 422: a removal or demotion did not name one transfer per open owned project. */
  transferRequired: "TRANSFER_REQUIRED",
  /** 422: the member owns more open projects than one command can change. */
  tooManyOwnedProjects: "TOO_MANY_OWNED_PROJECTS",
  /** 422 `TRANSITION_REJECTED`: the command needs an active member. */
  memberNotActive: "MEMBER_NOT_ACTIVE",
  /** 422 `TRANSITION_REJECTED`: reinstatement needs a suspended member. */
  memberNotSuspended: "MEMBER_NOT_SUSPENDED",
  /** 422 `TRANSITION_REJECTED`: removal is terminal. */
  memberRemoved: "MEMBER_REMOVED",
  /** 422 `TRANSITION_REJECTED`: a completed or canceled project keeps its owner. */
  projectClosed: "PROJECT_CLOSED",
  /** 409: the member's open projects or one of them changed since they were loaded. */
  ownedProjectsChanged: "OWNED_PROJECTS_CHANGED",
} as const;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(MEMBER_ADMIN_ID_MAX_LENGTH, `Use at most ${MEMBER_ADMIN_ID_MAX_LENGTH} characters.`);

const versionSchema = z.number().int().min(1);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

const reasonSchema = z
  .string("Enter a reason.")
  .trim()
  .min(1, "Enter a reason.")
  .max(MEMBER_ADMIN_REASON_MAX_LENGTH, `Use at most ${MEMBER_ADMIN_REASON_MAX_LENGTH} characters.`);

/** One open project handed to a new accountable owner. */
export const projectTransferSchema = z.strictObject({
  projectId: identifierSchema,
  /** User id of an eligible owner: the `owner`, or an active Director/CTO in a participating team. */
  ownerUserId: identifierSchema,
  /** The project version the client last loaded. */
  expectedVersion: expectedVersionSchema,
});
export type ProjectTransfer = z.infer<typeof projectTransferSchema>;

function hasDistinctProjects(transfers: readonly ProjectTransfer[]): boolean {
  return new Set(transfers.map((transfer) => transfer.projectId)).size === transfers.length;
}

const transfersSchema = z
  .array(projectTransferSchema)
  .max(MEMBER_OWNED_PROJECTS_MAX, `Transfer at most ${MEMBER_OWNED_PROJECTS_MAX} projects at once.`)
  .refine(hasDistinctProjects, "Transfer each project only once.");

/**
 * `PUT /api/v1/members/:userId/role` body. A demotion to `staff` of a member
 * who owns open projects names one transfer per project; otherwise
 * `transfers` is empty or absent.
 */
export const changeMemberRoleRequestSchema = z.strictObject({
  role: z.enum(ASSIGNABLE_MEMBER_ROLES, "Choose Director, CTO or Staff."),
  expectedVersion: expectedVersionSchema,
  transfers: transfersSchema.default([]),
});
export type ChangeMemberRoleInput = z.input<typeof changeMemberRoleRequestSchema>;
export type ChangeMemberRoleRequest = z.output<typeof changeMemberRoleRequestSchema>;

/** `POST /api/v1/members/:userId/suspend` body. */
export const suspendMemberRequestSchema = z.strictObject({
  reason: reasonSchema,
  expectedVersion: expectedVersionSchema,
});
export type SuspendMemberRequest = z.output<typeof suspendMemberRequestSchema>;

/** `POST /api/v1/members/:userId/reinstate` body. */
export const reinstateMemberRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
});
export type ReinstateMemberRequest = z.output<typeof reinstateMemberRequestSchema>;

/** `POST /api/v1/members/:userId/remove` body: one transfer per open owned project. */
export const removeMemberRequestSchema = z.strictObject({
  reason: reasonSchema,
  expectedVersion: expectedVersionSchema,
  transfers: transfersSchema.default([]),
});
export type RemoveMemberInput = z.input<typeof removeMemberRequestSchema>;
export type RemoveMemberRequest = z.output<typeof removeMemberRequestSchema>;

/** A project row a member command stamped, with its new version. */
const changedProjectSchema = z.strictObject({ id: z.string().min(1), version: versionSchema });

/**
 * Every member command (and its idempotent replay): the member as it is now,
 * the membership version the command committed, its mutation id and the
 * projects it changed.
 */
export const memberCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  member: ownerMemberDirectoryItemSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
  projects: z.array(changedProjectSchema),
});
export type MemberCommandResponse = z.infer<typeof memberCommandResponseSchema>;

/** One open (`draft`, `active`, `on_hold`) project the member is accountable owner of. */
export const memberOwnedProjectSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  lifecycle: projectLifecycleSchema,
  needsOwner: z.boolean(),
  version: versionSchema,
  /** Participating team ids, sorted ascending. */
  teamIds: z.array(z.string().min(1)),
});
export type MemberOwnedProject = z.infer<typeof memberOwnedProjectSchema>;

/**
 * `GET /api/v1/members/:userId/owned-projects` (`owner` only): ordered by
 * normalized name, then id, at most `MEMBER_OWNED_PROJECTS_MAX` rows; `truncated` when
 * the member owns more.
 */
export const memberOwnedProjectsResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(memberOwnedProjectSchema).max(MEMBER_OWNED_PROJECTS_MAX),
  truncated: z.boolean(),
});
export type MemberOwnedProjectsResponse = z.infer<typeof memberOwnedProjectsResponseSchema>;

/** `PUT /api/v1/projects/:projectId/owner` body (`owner` only). */
export const reassignProjectOwnerRequestSchema = z.strictObject({
  ownerUserId: identifierSchema,
  expectedVersion: expectedVersionSchema,
});
export type ReassignProjectOwnerRequest = z.output<typeof reassignProjectOwnerRequestSchema>;

/** Owner reassignment (and its replay): the project as it is now, its version and mutation id. */
export const reassignProjectOwnerResponseSchema = z.strictObject({
  ok: z.literal(true),
  project: projectDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type ReassignProjectOwnerResponse = z.infer<typeof reassignProjectOwnerResponseSchema>;
