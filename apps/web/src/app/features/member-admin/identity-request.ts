import { INVITABLE_ROLES } from "@dotteam/shared/contracts/members";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError } from "../../api/client";
import { handleSessionBoundaryError } from "../session/session-boundary";

// Owner calls to the TASK-008 identity endpoints under the Worker
// `/api/auth/*` handler (`auth.handler(request)`, DEC-029): create and revoke
// an invitation, issue a recovery link. These answer with Better Auth bodies
// (`{ code, message }` on failure), not the `/api/v1/*` envelope, so they do
// not go through `apiRequest`, which keeps only the status of such a body.
//
// One-time URL rule (TASK-047): the invitation and recovery URLs these calls
// return are handed straight to the calling dialog's component state. They are
// never put into the TanStack Query cache (no `useMutation`, which keeps the
// result in the mutation cache), Web Storage, the address bar or a log line.

export const IDENTITY_REQUEST_PATHS = {
  createInvitation: "/api/auth/invitation/create",
  revokeInvitation: "/api/auth/invitation/revoke",
  issueRecovery: "/api/auth/recovery/issue",
} as const;

type IdentityRequestPath = (typeof IDENTITY_REQUEST_PATHS)[keyof typeof IDENTITY_REQUEST_PATHS];

/** SPA pages that read the hand-off token from the URL fragment (TASK-008, TASK-037). */
const INVITATION_PAGE_PATH = "/invite";
const RECOVERY_PAGE_PATH = "/reset-password";

/**
 * A hand-off URL the screen may show: this origin, the expected page, no query
 * string and a non-empty `#token=` fragment. Anything else is not shown.
 */
function isHandOffUrl(value: string, pagePath: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  return (
    url.origin === window.location.origin &&
    url.pathname === pagePath &&
    url.search === "" &&
    url.username === "" &&
    url.password === "" &&
    typeof token === "string" &&
    token.length > 0
  );
}

const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** `POST /api/auth/invitation/create` success body (`identity-plugin.ts`). */
const createInvitationResponseSchema = z.object({
  invitation: z.object({
    id: z.string().min(1),
    email: z.string().min(1),
    role: z.enum(INVITABLE_ROLES),
    status: z.literal("pending"),
    expiresAt: utcInstantSchema,
  }),
  acceptUrl: z.string().refine((value) => isHandOffUrl(value, INVITATION_PAGE_PATH)),
});
export type CreateInvitationResponse = z.infer<typeof createInvitationResponseSchema>;

/** `POST /api/auth/invitation/revoke` success body. */
const revokeInvitationResponseSchema = z.object({ status: z.literal(true) });

/** `POST /api/auth/recovery/issue` success body. */
const issueRecoveryResponseSchema = z.object({
  userId: z.string().min(1),
  resetUrl: z.string().refine((value) => isHandOffUrl(value, RECOVERY_PAGE_PATH)),
  expiresInSeconds: z.number().int().positive().optional(),
});
export type IssueRecoveryResponse = z.infer<typeof issueRecoveryResponseSchema>;

/** Better Auth failure body; both fields are optional on proxies and the rate limiter. */
const betterAuthErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});

/** A refused or failed identity call: HTTP status (`0` = no answer) and the Better Auth `code`. */
export interface IdentityFailure {
  status: number;
  code: string | null;
  /** The Better Auth message; used only to tell which field a `400` is about, never shown. */
  message: string | null;
}

export type IdentityResult<Data> = { ok: true; data: Data } | { ok: false; failure: IdentityFailure };

const NO_ANSWER: IdentityFailure = { status: 0, code: null, message: null };

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function postIdentity<Data>(
  queryClient: QueryClient,
  path: IdentityRequestPath,
  body: Record<string, string>,
  schema: z.ZodType<Data>,
): Promise<IdentityResult<Data>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, failure: NO_ANSWER };
  }
  const json = await readJson(response);
  if (!response.ok) {
    if (response.status === 401) {
      // Signed out or session revoked: the same boundary as every `/api/v1/*` call.
      handleSessionBoundaryError(
        queryClient,
        new ApiError({ status: 401, code: "AUTH_REQUIRED", message: "", requestId: null }),
        undefined,
      );
    }
    const parsed = betterAuthErrorSchema.safeParse(json);
    return {
      ok: false,
      failure: {
        status: response.status,
        code: parsed.success ? (parsed.data.code ?? null) : null,
        message: parsed.success ? (parsed.data.message ?? null) : null,
      },
    };
  }
  const parsed = schema.safeParse(json);
  // A success body outside the contract (or a link to another origin or page) is never shown.
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, failure: NO_ANSWER };
}

/** Creates an invitation; the result carries the one-time accept URL. */
export function createInvitation(
  queryClient: QueryClient,
  input: { email: string; role: (typeof INVITABLE_ROLES)[number] },
): Promise<IdentityResult<CreateInvitationResponse>> {
  return postIdentity(queryClient, IDENTITY_REQUEST_PATHS.createInvitation, input, createInvitationResponseSchema);
}

/** Revokes a pending invitation; its link stops working at once. */
export function revokeInvitation(
  queryClient: QueryClient,
  invitationId: string,
): Promise<IdentityResult<{ status: true }>> {
  return postIdentity(
    queryClient,
    IDENTITY_REQUEST_PATHS.revokeInvitation,
    { invitationId },
    revokeInvitationResponseSchema,
  );
}

/** Issues a recovery link for another active member; the result carries the one-time reset URL. */
export function issueRecoveryLink(
  queryClient: QueryClient,
  userId: string,
): Promise<IdentityResult<IssueRecoveryResponse>> {
  return postIdentity(queryClient, IDENTITY_REQUEST_PATHS.issueRecovery, { userId }, issueRecoveryResponseSchema);
}

/** Where an identity refusal shows in its dialog. */
export type IdentityRefusal =
  | { kind: "field"; field: "email" | "role"; message: string }
  | { kind: "message"; message: string };

export const IDENTITY_FORBIDDEN_MESSAGE = "Only the workspace owner can manage members and invitations.";
export const IDENTITY_RATE_LIMITED_MESSAGE = "Too many requests. Wait a minute, then try again.";
export const IDENTITY_UNAVAILABLE_MESSAGE = "The request did not complete. Check your connection, then try again.";

/**
 * Maps a Better Auth `{ code }` (TASK-008 `identity-plugin.ts`) and status to
 * the text the dialog shows. `400`, `403`, `404`, `409` and `429` stay inline;
 * no refusal is retried automatically.
 */
export function identityRefusal(failure: IdentityFailure): IdentityRefusal {
  switch (failure.code) {
    case "EMAIL_ALREADY_REGISTERED":
      return { kind: "field", field: "email", message: "An account with this email already exists." };
    case "INVITATION_PENDING":
      return {
        kind: "field",
        field: "email",
        message: "A pending invitation for this email exists. Revoke it first, then invite again.",
      };
    case "ROLE_NOT_GRANTABLE":
      return { kind: "field", field: "role", message: "This role cannot be granted by invitation." };
    case "INVITATION_NOT_PENDING":
      return {
        kind: "message",
        message: "This invitation is no longer pending: it was accepted, revoked or has expired.",
      };
    case "INVITATION_NOT_FOUND":
      return { kind: "message", message: "This invitation no longer exists." };
    case "MEMBER_NOT_ACTIVE":
      return { kind: "message", message: "A recovery link can only be issued for an active member." };
    case "MEMBER_NOT_FOUND":
      return { kind: "message", message: "This member no longer exists." };
    case "RECOVERY_SELF_ISSUE_FORBIDDEN":
      return { kind: "message", message: "A recovery link cannot be issued for your own account." };
    case "VALIDATION_FAILED":
      // The plugin names the field first: `email must be …`, `role must be …`.
      if (failure.message?.startsWith("email")) {
        return { kind: "field", field: "email", message: "Enter a valid email address." };
      }
      if (failure.message?.startsWith("role")) {
        return { kind: "field", field: "role", message: "Choose Director, CTO or Staff." };
      }
      break;
    default:
      break;
  }
  switch (failure.status) {
    case 400:
      return { kind: "message", message: "Check the details, then try again." };
    case 403:
      return { kind: "message", message: IDENTITY_FORBIDDEN_MESSAGE };
    case 429:
      return { kind: "message", message: IDENTITY_RATE_LIMITED_MESSAGE };
    default:
      return { kind: "message", message: IDENTITY_UNAVAILABLE_MESSAGE };
  }
}
