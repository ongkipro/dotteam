// Shared team contract (`identity.teams`, TASK-040): the team list rows with
// their per-role field allowlists, the owner-only team command requests and
// the command response. Used by the Worker routes and the web client
// (docs/spec/07 §Shared service and data contract, AC-01, DEC-020).
import { z } from "zod";
import { pageSchema } from "./common";

export const TEAM_NAME_MAX_LENGTH = 120;
/** Upper bound for team and user ids (the guard's identifier limit). */
export const TEAM_ID_MAX_LENGTH = 128;

const identifierSchema = z
  .string()
  .min(1, "Choose a value.")
  .max(TEAM_ID_MAX_LENGTH, `Use at most ${TEAM_ID_MAX_LENGTH} characters.`);

const versionSchema = z.number().int().min(1);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

const teamNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a team name.")
  .max(TEAM_NAME_MAX_LENGTH, `Use at most ${TEAM_NAME_MAX_LENGTH} characters.`);

/** Field allowlist of one team row for every active member. */
const teamListItemShape = {
  id: z.string().min(1),
  name: z.string().min(1),
  /** Active members of the team. */
  memberCount: z.number().int().min(0),
  /** Whether the caller belongs to the team. */
  isMember: z.boolean(),
};

export const teamListItemSchema = z.strictObject(teamListItemShape);
export type TeamListItem = z.infer<typeof teamListItemSchema>;

/** The `owner` row adds the `version` a team command sends as `expectedVersion`. */
export const ownerTeamListItemSchema = z.strictObject({
  ...teamListItemShape,
  version: versionSchema,
});
export type OwnerTeamListItem = z.infer<typeof ownerTeamListItemSchema>;

/** `GET /api/v1/teams`: ordered by normalized name; one row shape per caller role. */
export const teamListResponseSchema = pageSchema(
  z.union([ownerTeamListItemSchema, teamListItemSchema]),
);
export type TeamListResponse = z.infer<typeof teamListResponseSchema>;

/** `POST /api/v1/teams` body (`owner` only, `Idempotency-Key` header). */
export const createTeamRequestSchema = z.strictObject({ name: teamNameSchema });
export type CreateTeamRequest = z.output<typeof createTeamRequestSchema>;

/** `PATCH /api/v1/teams/:teamId` body. */
export const renameTeamRequestSchema = z.strictObject({
  name: teamNameSchema,
  expectedVersion: expectedVersionSchema,
});
export type RenameTeamRequest = z.output<typeof renameTeamRequestSchema>;

/** `POST /api/v1/teams/:teamId/members` body; `userId` is the directory `id`. */
export const addTeamMemberRequestSchema = z.strictObject({
  userId: identifierSchema,
  expectedVersion: expectedVersionSchema,
});
export type AddTeamMemberRequest = z.output<typeof addTeamMemberRequestSchema>;

/** `DELETE /api/v1/teams/:teamId/members/:userId` body. */
export const removeTeamMemberRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
});
export type RemoveTeamMemberRequest = z.output<typeof removeTeamMemberRequestSchema>;

/**
 * Every team command (and its idempotent replay): the team as it is now, the
 * version the command committed and its mutation id.
 */
export const teamCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  team: ownerTeamListItemSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type TeamCommandResponse = z.infer<typeof teamCommandResponseSchema>;

/**
 * `reason` of the `422` that refuses a member removal because a non-closed
 * project's accountable owner would be left outside every participating team.
 */
export const TEAM_REMOVAL_OWNER_REASON = "ACCOUNTABLE_OWNER_OUTSIDE_TEAMS";
