import type { ClientJourneyAllowedActions } from "@dotteam/shared/contracts/projects";
import {
  CLIENT_JOURNEY_CONFLICT_REASONS,
  CLIENT_JOURNEY_REJECTION_REASONS,
  type ClientPublicationStatus,
  type ExternalApprovalChannel,
} from "@dotteam/shared/contracts/client-journey";
import { ApiError } from "../../api/client";
import type { TimelineWriteError } from "../project-timeline/timeline-logic";

// Pure wording and request rules of the `UI-10` publication editor
// (`ui.client-editor`, TASK-103): why Publish is unavailable, how each refused
// write reads (the two `409`s are different answers, `B04-L1-06`) and the
// Idempotency-Key of an intent. Authority, health and completeness come from
// the API; nothing here decides them.

export const OWNER_ONLY_PUBLISH = "Only the owner can publish";
export const SOURCES_CHANGED_TITLE = "Sources changed since preview — refresh preview";
export const SOURCES_CHANGED_DETAIL =
  "What the page is computed from, such as progress, health or today's date, is no longer what this preview shows. Nothing was published and your draft is kept.";
export const DRAFT_CHANGED_TITLE = "The draft changed elsewhere";
export const DRAFT_CHANGED_DETAIL =
  "A newer draft was saved after you opened this one. Your text is still here. Load the latest draft to continue: what you typed stays, everything else is updated.";

const UNAVAILABLE_MESSAGE = "The change was not saved. Check your connection, then try again. Your entries are kept.";
const NOT_FOUND_MESSAGE = "This is no longer available. It may have been removed, or your access changed.";
const FORBIDDEN_MESSAGE = "You can no longer do this on this project. Reload the page to see what you can do now.";

const REJECTION_MESSAGES: Readonly<Record<string, string>> = {
  [CLIENT_JOURNEY_REJECTION_REASONS.projectArchived]: "The project is archived, so its draft and publications cannot change.",
  [CLIENT_JOURNEY_REJECTION_REASONS.publicationWithdrawn]: "This version is already withdrawn.",
  [CLIENT_JOURNEY_REJECTION_REASONS.riskExplanationRequired]:
    "The project is at risk or off track, so the client needs a risk note before this can be published.",
};

function rejectionMessage(error: ApiError): string {
  return (error.reason === null ? undefined : REJECTION_MESSAGES[error.reason]) ?? error.message;
}

/** `sources_changed` asks for a new preview; any other `409` means the draft version moved. */
export function isSourcesChanged(error: ApiError): boolean {
  return error.code === "VERSION_CONFLICT" && error.reason === CLIENT_JOURNEY_CONFLICT_REASONS.sourcesChanged;
}

export function isVersionConflict(error: ApiError): boolean {
  return (error.code === "VERSION_CONFLICT" || error.code === "IDEMPOTENCY_CONFLICT") && !isSourcesChanged(error);
}

/** A refused save, publish, withdrawal or approval in one sentence (not for a `409`). */
export function refusalMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return UNAVAILABLE_MESSAGE;
  switch (error.code) {
    case "TRANSITION_REJECTED":
      return rejectionMessage(error);
    case "VALIDATION_FAILED":
      return error.message;
    case "FORBIDDEN":
      return FORBIDDEN_MESSAGE;
    case "NOT_FOUND":
      return NOT_FOUND_MESSAGE;
    default:
      return UNAVAILABLE_MESSAGE;
  }
}

/** A refused withdrawal or approval in the shape the shared dialog frame shows. */
export function dialogWriteError(error: unknown): TimelineWriteError {
  if (error instanceof ApiError && isVersionConflict(error)) return { kind: "conflict" };
  if (error instanceof ApiError && error.code === "VALIDATION_FAILED") {
    const fields: Record<string, string> = {};
    for (const [field, messages] of Object.entries(error.fieldErrors)) {
      const message = messages?.[0];
      if (message !== undefined) fields[field] = message;
    }
    return { kind: "fields", fields, message: error.message };
  }
  return { kind: "refused", reason: error instanceof ApiError ? error.reason : null, message: refusalMessage(error) };
}

/** Why this reader may not publish at all, or `null` when the API allows it. */
export function publishRefusal(
  allowedActions: Pick<ClientJourneyAllowedActions, "publish">,
  requiresOwnerApproval: boolean,
): string | null {
  if (allowedActions.publish) return null;
  return requiresOwnerApproval ? OWNER_ONLY_PUBLISH : "You cannot publish this project.";
}

export interface PublishReadiness {
  /** `null` before the first save. */
  draftVersion: number | null;
  unsavedChanges: boolean;
  draftChangedElsewhere: boolean;
  /** The preview on screen: the draft version it shows, or why there is none. */
  preview: { status: "loading" } | { status: "refused" } | { status: "failed" } | { status: "shown"; draftVersion: number };
  /** A publish of the preview on screen answered `sources_changed`. */
  sourcesChanged: boolean;
}

/** Why there is nothing to publish now, or `null`: only a saved draft whose preview is on screen can be published. */
export function publishBlockedReason(readiness: PublishReadiness): string | null {
  if (readiness.draftVersion === null) return "Save the draft to preview and publish it.";
  if (readiness.draftChangedElsewhere) return "Load the latest draft before publishing.";
  if (readiness.unsavedChanges) return "Save your changes first: only the saved draft can be published.";
  switch (readiness.preview.status) {
    case "loading":
      return "Preparing the preview…";
    case "refused":
      return "Complete the marked fields to preview and publish.";
    case "failed":
      return "Only a draft with its preview on screen can be published.";
    case "shown":
      if (readiness.preview.draftVersion !== readiness.draftVersion) return "Refresh the preview before publishing.";
      return readiness.sourcesChanged ? "Refresh the preview before publishing." : null;
  }
}

/**
 * Idempotency-Keys by intent: the same command with the same body keeps its
 * key for every retry, a changed body or a command after a success gets a new
 * one. The Worker accepts `[A-Za-z0-9._:-]{1,128}`.
 */
export class IntentKeys {
  private readonly keys = new Map<string, { key: string; body: string }>();

  keyFor(command: string, body: unknown): string {
    const text = JSON.stringify(body);
    const current = this.keys.get(command);
    if (current?.body === text) return current.key;
    const key = `web-client-${command}:${crypto.randomUUID()}`;
    this.keys.set(command, { key, body: text });
    return key;
  }

  /** After an answer that settles the intent: a success, or a conflict that needs a new decision. */
  settled(command: string): void {
    this.keys.delete(command);
  }
}

export const PUBLICATION_STATUS_LABELS: Readonly<Record<ClientPublicationStatus, string>> = {
  current: "Current",
  superseded: "Superseded",
  withdrawn: "Withdrawn",
};

export const DELIVERABLE_KIND_LABELS = { image: "Image", pdf: "PDF", link: "Link" } as const;

export const APPROVAL_CHANNEL_LABELS: Readonly<Record<ExternalApprovalChannel, string>> = {
  whatsapp: "WhatsApp",
  email: "Email",
  meeting: "Meeting",
  other: "Other",
};
