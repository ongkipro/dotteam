import { MEMBER_ADMIN_REASONS } from "@dotteam/shared/contracts/member-admin";
import { ApiError } from "../../api/client";

// How a refused or failed `/api/v1/*` member or team-membership command
// (TASK-051, TASK-040) shows in its dialog. Every outcome stays inside the
// open dialog; nothing is retried automatically.

/** Request fields a member dialog edits; their `422` messages show beside that control. */
export type MemberCommandField = "reason" | "role" | "transfers" | "userId";

export type MemberCommandFailure =
  /** `422 VALIDATION_FAILED` on one of the dialog's own fields. */
  | { kind: "field"; field: MemberCommandField; message: string; reason: string | null }
  /** `409 VERSION_CONFLICT`: the member (or, with `ownedProjectsChanged`, one of its projects) changed. */
  | { kind: "version-conflict"; ownedProjectsChanged: boolean }
  /** A refusal the dialog cannot fix by retrying (state transition, too many projects, gone). */
  | { kind: "refusal"; message: string }
  /** Anything else, with the message the dialog shows; retrying may help. */
  | { kind: "message"; message: string };

export const MEMBER_COMMAND_FORBIDDEN_MESSAGE = "Only the workspace owner can manage members.";
export const MEMBER_COMMAND_NOT_FOUND_MESSAGE =
  "This member is no longer available. Close this dialog to see the current list.";
export const MEMBER_COMMAND_REPLAY_CONFLICT_MESSAGE =
  "This dialog already sent a different change. Close it and open it again to try once more.";
export const MEMBER_COMMAND_RATE_LIMITED_MESSAGE = "Too many requests. Wait a moment, then try again.";
export const MEMBER_COMMAND_UNAVAILABLE_MESSAGE =
  "The change was not saved. Check your connection, then try again.";

const TRANSITION_MESSAGES: Readonly<Record<string, string>> = {
  [MEMBER_ADMIN_REASONS.memberNotActive]:
    "This member is no longer active. Close this dialog to see the current list.",
  [MEMBER_ADMIN_REASONS.memberNotSuspended]:
    "This member is no longer suspended. Close this dialog to see the current list.",
  [MEMBER_ADMIN_REASONS.memberRemoved]: "This member has been removed. Removal cannot be undone.",
  [MEMBER_ADMIN_REASONS.projectClosed]: "A completed or canceled project keeps its owner.",
};

export function memberCommandFailure(error: unknown, fields: readonly MemberCommandField[]): MemberCommandFailure {
  if (!(error instanceof ApiError)) {
    return { kind: "message", message: MEMBER_COMMAND_UNAVAILABLE_MESSAGE };
  }
  switch (error.code) {
    case "VALIDATION_FAILED": {
      if (error.reason === MEMBER_ADMIN_REASONS.tooManyOwnedProjects) {
        const message = Object.values(error.fieldErrors)[0]?.[0] ?? error.message;
        return { kind: "refusal", message };
      }
      for (const field of fields) {
        const message = error.fieldErrors[field]?.[0];
        if (message) return { kind: "field", field, message, reason: error.reason };
      }
      // A key or body problem is not the user's input; show the API's message.
      const otherMessage = Object.values(error.fieldErrors)[0]?.[0];
      return { kind: "message", message: otherMessage ?? error.message };
    }
    case "VERSION_CONFLICT":
      return {
        kind: "version-conflict",
        ownedProjectsChanged: error.reason === MEMBER_ADMIN_REASONS.ownedProjectsChanged,
      };
    case "TRANSITION_REJECTED":
      return {
        kind: "refusal",
        message: (error.reason ? TRANSITION_MESSAGES[error.reason] : undefined) ?? error.message,
      };
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "refusal", message: MEMBER_COMMAND_REPLAY_CONFLICT_MESSAGE };
    case "FORBIDDEN":
      return { kind: "refusal", message: MEMBER_COMMAND_FORBIDDEN_MESSAGE };
    case "NOT_FOUND":
      return { kind: "refusal", message: MEMBER_COMMAND_NOT_FOUND_MESSAGE };
    case "RATE_LIMITED":
      return { kind: "message", message: MEMBER_COMMAND_RATE_LIMITED_MESSAGE };
    default:
      return { kind: "message", message: MEMBER_COMMAND_UNAVAILABLE_MESSAGE };
  }
}
