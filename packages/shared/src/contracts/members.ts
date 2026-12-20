// Shared member directory and invitation list contract (`identity.directory`,
// TASK-040): per-role field allowlists of the member directory and the
// owner-only invitation list. An invitation row never carries the token or
// its hash (docs/spec/08 §Authentication, invitation and offboarding contract,
// AC-01, AC-02, DEC-020).
import { z } from "zod";
import type { OrgRole } from "../roles/index";
import { pageSchema } from "./common";

export const MEMBER_ROLES = ["owner", "director", "cto", "staff"] as const satisfies readonly OrgRole[];

export const MEMBER_STATUSES = ["active", "suspended", "removed"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** `owner` is never invitable (DEC-020, DEC-032). */
export const INVITABLE_ROLES = ["director", "cto", "staff"] as const satisfies readonly OrgRole[];

/** Stored `pending`, `accepted`, `revoked`, plus `expired` for a pending row past `expiresAt`. */
export const INVITATION_LIST_STATUSES = ["pending", "accepted", "revoked", "expired"] as const;
export type InvitationListStatus = (typeof INVITATION_LIST_STATUSES)[number];

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** Field allowlist of one directory row for every active member. */
const memberDirectoryItemShape = {
  /** The member's user id. */
  id: z.string().min(1),
  name: z.string(),
  role: z.enum(MEMBER_ROLES),
  /** Teams the member belongs to, sorted ascending. */
  teamIds: z.array(z.string().min(1)),
};

export const memberDirectoryItemSchema = z.strictObject(memberDirectoryItemShape);
export type MemberDirectoryItem = z.infer<typeof memberDirectoryItemSchema>;

/** The `owner` row adds email, status and the membership `version`. */
export const ownerMemberDirectoryItemSchema = z.strictObject({
  ...memberDirectoryItemShape,
  email: z.string().min(1),
  status: z.enum(MEMBER_STATUSES),
  version: z.number().int().min(1),
});
export type OwnerMemberDirectoryItem = z.infer<typeof ownerMemberDirectoryItemSchema>;

/**
 * `GET /api/v1/members`: ordered by name, then id. Non-owners get active
 * members only, without email, status or version.
 */
export const memberDirectoryResponseSchema = pageSchema(
  z.union([ownerMemberDirectoryItemSchema, memberDirectoryItemSchema]),
);
export type MemberDirectoryResponse = z.infer<typeof memberDirectoryResponseSchema>;

/** Field allowlist of one invitation row (`owner` only). */
export const invitationListItemSchema = z.strictObject({
  id: z.string().min(1),
  email: z.string().min(1),
  role: z.enum(INVITABLE_ROLES),
  status: z.enum(INVITATION_LIST_STATUSES),
  expiresAt: utcInstantSchema,
  createdAt: utcInstantSchema,
});
export type InvitationListItem = z.infer<typeof invitationListItemSchema>;

/** `GET /api/v1/invitations`: newest first. */
export const invitationListResponseSchema = pageSchema(invitationListItemSchema);
export type InvitationListResponse = z.infer<typeof invitationListResponseSchema>;
