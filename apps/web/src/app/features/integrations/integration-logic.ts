import type { GithubEvent, IntegrationReceiptOutcome } from "@dotteam/shared/contracts/github-evidence";
import {
  INTEGRATION_REJECTION_REASONS,
  type GithubMapping,
  type PatScope,
  type PatTransportScope,
  type PatViewStatus,
  type PersonalAccessToken,
} from "@dotteam/shared/contracts/integrations";
import { ApiError } from "../../api/client";
import { formatWibInstant } from "../../lib/format";

type IntegrationStatusTone = "info" | "warning" | "neutral";

// Display metadata and failure mapping for the Integrations screen (`ui.integrations`,
// TASK-130). All lists and limits come directly from `@dotteam/shared`.

const WIB_TIME_TAIL = /(\d{2}:\d{2} WIB)$/;

/** Splits `formatWibInstant` before `HH:mm WIB` so tables keep time and zone together on one line. */
export function splitWibInstant(instant: string): { date: string; time: string | null } {
  const full = formatWibInstant(instant);
  const match = WIB_TIME_TAIL.exec(full);
  if (!match) return { date: full, time: null };
  return { date: full.slice(0, match.index).trimEnd(), time: match[1]! };
}

export interface PatScopeDetail {
  label: string;
  description: string;
}

export const PAT_SCOPE_DETAILS: Readonly<Record<PatScope, PatScopeDetail>> = {
  "projects:read": {
    label: "projects:read",
    description: "Read projects, milestones, baselines, health, handovers, teams and calendar.",
  },
  "tasks:read": {
    label: "tasks:read",
    description: "Read tasks, activity, comments, blockers, My Work and search results.",
  },
  "updates:read": {
    label: "updates:read",
    description: "Read project updates, check-ins and inbox items.",
  },
  "reports:read": {
    label: "reports:read",
    description: "Read weekly summaries and missing check-in reports.",
  },
  "client:preview": {
    label: "client:preview",
    description: "Read client journey drafts and previews without publishing.",
  },
  "tasks:write": {
    label: "tasks:write",
    description: "Create and edit tasks, blockers, comments and evidence. Cannot mark tasks done or canceled.",
  },
  "updates:write": {
    label: "updates:write",
    description: "Create, edit and post updates, check-ins and update comments.",
  },
};

export const PAT_TRANSPORT_DETAILS: Readonly<Record<PatTransportScope, { label: string; description: string }>> = {
  cli: {
    label: "CLI",
    description: "For the command-line tool (REST /api/v1/* endpoints).",
  },
  mcp: {
    label: "MCP",
    description: "For an AI assistant (/mcp endpoint).",
  },
  both: {
    label: "CLI and MCP",
    description: "For both the command-line tool and an AI assistant (REST /api/v1/* and /mcp).",
  },
};

export const PAT_STATUS_DISPLAY: Readonly<Record<PatViewStatus, { label: string; tone: IntegrationStatusTone }>> = {
  active: { label: "Active", tone: "info" },
  expired: { label: "Expired", tone: "warning" },
  revoked: { label: "Revoked", tone: "neutral" },
};

export const GITHUB_EVENT_DETAILS: Readonly<Record<GithubEvent, { label: string; description: string }>> = {
  pull_request: {
    label: "Pull requests",
    description: "Attach pull request events matching a task ID as suggested evidence.",
  },
  check_run: {
    label: "Check runs",
    description: "Attach same-repository CI check runs as suggested evidence.",
  },
};

export const GITHUB_OUTCOME_LABELS: Readonly<Record<IntegrationReceiptOutcome, string>> = {
  attached: "Attached",
  duplicate: "Duplicate",
  out_of_order: "Out of order",
  unmapped: "Unmapped",
  ignored: "Ignored",
};

const WEBHOOK_EVENT_LABELS: Readonly<Record<string, string>> = {
  pull_request: "Pull request",
  check_run: "Check run",
  push: "Push",
  ping: "Ping",
  issues: "Issue",
  issue_comment: "Issue comment",
  pull_request_review: "Pull request review",
  workflow_run: "Workflow run",
  deployment_status: "Deployment status",
  release: "Release",
};

/** Readable label for a webhook event name; unknown events keep their raw name. */
export function formatWebhookEventLabel(event: string): string {
  return WEBHOOK_EVENT_LABELS[event] ?? event;
}

/** Splits `owner/repo` on the first slash so renderers can place a `<wbr>` right after `/`. */
export function splitRepoFullName(name: string): { owner: string; repo: string } | null {
  const slash = name.indexOf("/");
  if (slash <= 0 || slash >= name.length - 1) return null;
  return { owner: name.slice(0, slash), repo: name.slice(slash + 1) };
}

/** Stable partition placing active tokens before expired and revoked rows. */
export function sortTokensActiveFirst(tokens: readonly PersonalAccessToken[]): PersonalAccessToken[] {
  const active: PersonalAccessToken[] = [];
  const inactive: PersonalAccessToken[] = [];
  for (const token of tokens) {
    if (token.status === "active") active.push(token);
    else inactive.push(token);
  }
  return [...active, ...inactive];
}

/** Stable partition placing active mappings before revoked rows. */
export function sortMappingsActiveFirst(mappings: readonly GithubMapping[]): GithubMapping[] {
  const active: GithubMapping[] = [];
  const inactive: GithubMapping[] = [];
  for (const mapping of mappings) {
    if (mapping.status === "active") active.push(mapping);
    else inactive.push(mapping);
  }
  return [...active, ...inactive];
}

/** Dynamic GitHub webhook setup instructions naming the selected events with GitHub's own labels. */
export function githubSetupSteps(allowedEvents: readonly GithubEvent[]): string[] {
  const labels = allowedEvents.map((event) => GITHUB_EVENT_DETAILS[event].label);
  const eventsText =
    labels.length === 0
      ? "the events selected for this mapping"
      : labels.length === 1
        ? labels[0]!
        : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
  return [
    "Open the repository's Settings > Webhooks and select Add webhook.",
    "Paste the Payload URL above and set Content type to application/json.",
    `Paste the Secret above. Choose "Let me select individual events", then tick ${eventsText}.`,
    "Save the webhook, then return here to confirm a verified delivery appears in the table.",
  ];
}

/**
 * Strict whole-number parser for expiry days. Returns `NaN` (never `undefined`)
 * for blank or non-integer text so the shared schema's `.default(30)` never
 * silently turns bad input into a 30-day token.
 */
export function parseExpiryDays(raw: string): number {
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) return Number.NaN;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

/** True when `error` indicates a network/offline failure (`ApiError` status 0). */
export function isOfflineError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}

/** True when `error` is a `403 FORBIDDEN` API response. */
export function isForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

export type IntegrationCommandContext =
  | "token-create"
  | "token-revoke"
  | "mapping-create"
  | "mapping-revoke"
  | "mapping-reveal";

export type IntegrationCommandFailure =
  | { kind: "field"; fieldErrors: Readonly<Record<string, string>> }
  | { kind: "version-conflict" }
  | { kind: "already-created"; message: string }
  | { kind: "already-revoked"; message: string }
  | { kind: "refusal"; message: string; refresh?: boolean }
  | { kind: "message"; message: string; refresh?: boolean };

const GENERIC_UNAVAILABLE = "The service is temporarily unavailable. Try again shortly.";
const OFFLINE_MESSAGE = "You appear to be offline. Check your connection, then try again.";
const RATE_LIMITED_MESSAGE = "Too many requests. Wait a moment, then try again.";
const REPLAY_CONFLICT_MESSAGE = "This dialog already sent a different change. Close it and open it again to try once more.";
const MAPPING_ALREADY_EXISTS_MESSAGE = "This repository already has an active mapping.";
const WEBHOOK_UNAVAILABLE_MESSAGE =
  "Webhooks are temporarily unavailable. If this continues, check the server webhook secret.";

function isTimeoutError(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
}

function forbiddenMessage(context: IntegrationCommandContext): string {
  if (context === "token-create" || context === "token-revoke") {
    return "Only the workspace owner can manage access tokens.";
  }
  return "Only the owner, or a Director or CTO in this project's teams, can manage this repository mapping.";
}

function notFoundMessage(context: IntegrationCommandContext): string {
  switch (context) {
    case "token-create":
      return "That member is no longer available. Close this dialog to refresh the list.";
    case "token-revoke":
      return "This token is no longer available. Close this dialog to refresh the list.";
    case "mapping-create":
      return "That project is no longer available. Close this dialog to refresh the list.";
    case "mapping-revoke":
    case "mapping-reveal":
      return "This repository mapping is no longer available. Close this dialog to refresh the list.";
  }
}

/**
 * Maps an API or network error from any Integrations command into safe,
 * context-specific UI state without leaking hidden projects or secrets.
 */
export function integrationCommandFailure(
  error: unknown,
  context: IntegrationCommandContext,
): IntegrationCommandFailure {
  if (isTimeoutError(error)) {
    return {
      kind: "message",
      message: "The request timed out before finishing. Refresh the list before retrying.",
      refresh: true,
    };
  }
  if (!(error instanceof ApiError)) {
    return { kind: "message", message: "The action could not be completed. Try again." };
  }
  if (error.status === 0) {
    return { kind: "message", message: OFFLINE_MESSAGE, refresh: true };
  }
  switch (error.code) {
    case "VALIDATION_FAILED": {
      if (error.reason === INTEGRATION_REJECTION_REASONS.mappingRevoked) {
        return { kind: "already-revoked", message: "This repository mapping is revoked. Its secret can no longer be revealed." };
      }
      const mapped: Record<string, string> = {};
      for (const [key, messages] of Object.entries(error.fieldErrors)) {
        if (messages[0]) mapped[key] = messages[0];
      }
      if (Object.keys(mapped).length > 0) {
        return { kind: "field", fieldErrors: mapped };
      }
      return { kind: "message", message: error.message };
    }
    case "TRANSITION_REJECTED": {
      if (error.reason === INTEGRATION_REJECTION_REASONS.tokenAlreadyCreated) {
        return {
          kind: "already-created",
          message: "This token was already created and cannot be shown again. Close this dialog and revoke it if you did not copy it.",
        };
      }
      if (error.reason === INTEGRATION_REJECTION_REASONS.tokenRevoked) {
        return { kind: "already-revoked", message: "This token is already revoked." };
      }
      if (error.reason === INTEGRATION_REJECTION_REASONS.mappingRevoked) {
        return { kind: "already-revoked", message: "This repository mapping is already revoked." };
      }
      return { kind: "refusal", message: error.message };
    }
    case "VERSION_CONFLICT":
      if (context === "mapping-create") {
        // Neutral 409: never reveal whether the conflicting mapping is in a visible or hidden project.
        return { kind: "refusal", message: MAPPING_ALREADY_EXISTS_MESSAGE };
      }
      return { kind: "version-conflict" };
    case "IDEMPOTENCY_CONFLICT":
      return { kind: "refusal", message: REPLAY_CONFLICT_MESSAGE, refresh: true };
    case "FORBIDDEN":
      return { kind: "refusal", message: forbiddenMessage(context) };
    case "NOT_FOUND":
      return { kind: "refusal", message: notFoundMessage(context) };
    case "RATE_LIMITED":
      return { kind: "message", message: RATE_LIMITED_MESSAGE };
    case "TEMPORARILY_UNAVAILABLE":
      if (context === "mapping-create" || context === "mapping-reveal") {
        return { kind: "message", message: WEBHOOK_UNAVAILABLE_MESSAGE };
      }
      return { kind: "message", message: error.message || GENERIC_UNAVAILABLE };
    default:
      return { kind: "message", message: error.message || GENERIC_UNAVAILABLE };
  }
}

/** Human-readable offline or server-error description; blames the connection only when offline. */
export function listLoadErrorDescription(error: unknown): string {
  if (isOfflineError(error)) return OFFLINE_MESSAGE;
  return "The server could not complete this request. Try again shortly.";
}
