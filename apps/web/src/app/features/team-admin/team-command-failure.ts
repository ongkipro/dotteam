import { TEAM_REMOVAL_OWNER_REASON } from "@dotteam/shared/contracts/teams";
import { ApiError } from "../../api/client";

// How a refused or failed team command (TASK-040) shows in its dialog. Every
// outcome stays inside the open dialog; nothing is retried automatically.

/** The request field a dialog edits; its `422` messages show under that control. */
export type TeamCommandField = "name" | "userId";

export type TeamCommandFailure =
  /** `422` on the dialog's own field: duplicate name, inactive member, owner-eligibility refusal. */
  | { kind: "field"; field: TeamCommandField; message: string; ownerRefusal: boolean }
  /** `409 VERSION_CONFLICT`: the team changed after the dialog opened. */
  | { kind: "version-conflict" }
  /** Any other refusal or failure, with the message the dialog shows. */
  | { kind: "message"; message: string };

export const TEAM_COMMAND_FORBIDDEN_MESSAGE = "Only the workspace owner can manage teams.";
export const TEAM_COMMAND_NOT_FOUND_MESSAGE = "This team is no longer available. Close this dialog to see the current list.";
export const TEAM_COMMAND_REPLAY_CONFLICT_MESSAGE =
  "This dialog already sent a different change. Close it and open it again to try once more.";
export const TEAM_COMMAND_RATE_LIMITED_MESSAGE = "Too many requests. Wait a moment, then try again.";
export const TEAM_COMMAND_UNAVAILABLE_MESSAGE =
  "The change was not saved. Check your connection, then try again.";

export function teamCommandFailure(error: unknown, field: TeamCommandField): TeamCommandFailure {
  if (!(error instanceof ApiError)) {
    return { kind: "message", message: TEAM_COMMAND_UNAVAILABLE_MESSAGE };
  }
  switch (error.code) {
    case "VALIDATION_FAILED": {
      const fieldMessage = error.fieldErrors[field]?.[0];
      if (fieldMessage) {
        return {
          kind: "field",
          field,
          message: fieldMessage,
          ownerRefusal: error.reason === TEAM_REMOVAL_OWNER_REASON,
        };
      }
      // A key or body problem is not the user's input; show the API's message.
      const otherMessage = Object.values(error.fieldErrors)[0]?.[0];
      return { kind: "message", message: otherMessage ?? error.message };
    }
    case "VERSION_CONFLICT":
      return { kind: "version-conflict" };
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "message", message: TEAM_COMMAND_REPLAY_CONFLICT_MESSAGE };
    case "FORBIDDEN":
      return { kind: "message", message: TEAM_COMMAND_FORBIDDEN_MESSAGE };
    case "NOT_FOUND":
      return { kind: "message", message: TEAM_COMMAND_NOT_FOUND_MESSAGE };
    case "RATE_LIMITED":
      return { kind: "message", message: TEAM_COMMAND_RATE_LIMITED_MESSAGE };
    default:
      return { kind: "message", message: TEAM_COMMAND_UNAVAILABLE_MESSAGE };
  }
}
