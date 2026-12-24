// Shared Client Project Journey contract (`api.client-journey-contract`,
// TASK-096; docs/spec/05, DEC-024, Batch 04 rules `B04-L1-01`, `B04-L1-03`,
// `B04-L1-05`, `B04-L1-06`, `B04-L2-01`–`10`): the shared client draft, the
// strict allowlisted publication snapshot (`clientSnapshotSchema`, the only
// shape `/p/*` ever renders), the client-journey and sharing request/response
// shapes, and the stable 422/409 `reason` refinements. Used by the Worker
// routes, the renderer and the web client. Limits equal the 0007 CHECKs in
// `apps/web/src/db/client-journey-schema.ts`.
import { z } from "zod";
import {
  DEFAULT_PUBLICATION_CADENCE_DAYS,
  FINAL_HANDOVER_DEFAULT_DAYS,
  FINAL_HANDOVER_MAX_DAYS,
} from "../client-publication/index";
import { isCalendarDate, WIB_TIME_ZONE } from "../time/index";
import {
  PERIOD_KPI_NAME_MAX_LENGTH,
  PERIOD_KPI_SOURCE_MAX_LENGTH,
  PERIOD_KPI_UNIT_MAX_LENGTH,
  expectedVersionSchema,
} from "./milestones";
import {
  PROJECT_HEALTH_STATES,
  PROJECT_LIFECYCLES,
  clientJourneyAllowedActionsSchema,
  projectCommandResponseSchema,
} from "./projects";

export const CLIENT_DRAFT_JSON_MAX_LENGTH = 32_768;
export const CLIENT_PAYLOAD_JSON_MAX_LENGTH = 65_536;
export const CLIENT_HEADLINE_MAX_LENGTH = 120;
export const CLIENT_OBJECTIVE_MAX_LENGTH = 600;
export const CLIENT_UPDATE_SUMMARY_MAX_LENGTH = 1_200;
export const CLIENT_UPDATE_DETAILS_MAX_LENGTH = 4_000;
export const CLIENT_NEXT_ACTION_MAX_LENGTH = 300;
export const CLIENT_CONTACT_NAME_MAX_LENGTH = 120;
export const CLIENT_CONTACT_CHANNEL_MAX_LENGTH = 160;
export const CLIENT_RISK_NOTE_MAX_LENGTH = 400;
export const CLIENT_MILESTONE_TITLE_MAX_LENGTH = 120;
/** One baseline holds at most 24 milestones (`BASELINE_MILESTONES_MAX`). */
export const CLIENT_MILESTONES_MAX = 24;
export const CLIENT_DELIVERABLES_MAX = 12;
export const CLIENT_DELIVERABLE_TITLE_MAX_LENGTH = 120;
export const CLIENT_ALT_TEXT_MAX_LENGTH = 240;
export const CLIENT_LINK_URL_MAX_LENGTH = 2_048;
export const CLIENT_PERIOD_KPIS_MAX = 50;
/** Earlier non-withdrawn publications a snapshot carries in its release log (`B04-L2-06`). */
export const CLIENT_RELEASE_LOG_MAX = 10;
export const CLIENT_CHANGE_NOTE_MAX_LENGTH = 400;
export const CLIENT_WITHDRAWAL_REASON_MAX_LENGTH = 400;
export const CLIENT_SOURCE_SIGNATURE_MAX_LENGTH = 512;
export const CLIENT_HISTORY_MAX = 50;
export const DELIVERABLE_CANDIDATES_MAX = 50;
export const EXTERNAL_APPROVER_NAME_MAX_LENGTH = 120;
export const EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH = 500;
export const EXTERNAL_APPROVAL_NOTE_MAX_LENGTH = 1_000;
export const SHARE_LINK_LABEL_MAX_LENGTH = 80;
export const SHARE_LINK_REVOKE_REASON_MAX_LENGTH = 400;
/** Active links per project (`B04-L2-08`); the 21st create is `422 share_link_limit`. */
export const SHARE_LINK_ACTIVE_MAX = 20;
export const SHARE_LINK_EXPIRY_DAYS_MAX = 365;
export const PUBLICATION_CADENCE_DAYS_MAX = 30;
/** Path prefix of the public journey (`/p/<token>`). */
export const PUBLIC_JOURNEY_PATH_PREFIX = "/p/";
/** 32 random bytes in base64url (`B04-L1-03`). */
export const SHARE_LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Public deliverable id inside one publication (the 0007 `public_id` CHECK). */
export const CLIENT_ASSET_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** `UI-10` label of a typed approval; never a verified client action (`B04-L2-10`). */
export const EXTERNAL_APPROVAL_LABEL = "Manually recorded external approval";

export { DEFAULT_PUBLICATION_CADENCE_DAYS, FINAL_HANDOVER_DEFAULT_DAYS, FINAL_HANDOVER_MAX_DAYS };

/** Stable `reason` refinements of a 422 `TRANSITION_REJECTED` on client-journey and sharing writes. */
export const CLIENT_JOURNEY_REJECTION_REASONS = {
  /** Draft saves, publish, link creation, cadence edits and a second archive on an archived project. */
  projectArchived: "project_archived",
  /** Unarchive of a project that is not archived. */
  projectNotArchived: "project_not_archived",
  /** Archive of a project whose lifecycle is not `completed` or `canceled`. */
  projectNotClosed: "project_not_closed",
  /** A `Final Handover` link needs a current publication to pin. */
  noCurrentPublication: "no_current_publication",
  /** `At risk` or `Off track` health without a risk note (`B04-L2-03`). */
  riskExplanationRequired: "risk_explanation_required",
  /** A deliverable is not a live, non-withdrawn evidence revision of this project (`B04-L2-07`). */
  assetUnavailable: "asset_unavailable",
  /** The project already has `SHARE_LINK_ACTIVE_MAX` active links. */
  shareLinkLimit: "share_link_limit",
  /** A retried create had already committed: its token cannot be shown again and no second link is made. */
  shareLinkAlreadyCreated: "share_link_already_created",
  /** Approvals and deliverable withdrawals on a withdrawn publication. */
  publicationWithdrawn: "publication_withdrawn",
  /** Tombstoning a file a link can still serve (`B04-L2-13`). */
  filePublished: "file_published",
} as const;
export type ClientJourneyRejectionReason =
  (typeof CLIENT_JOURNEY_REJECTION_REASONS)[keyof typeof CLIENT_JOURNEY_REJECTION_REASONS];

/** Stable `reason` of a 409 `VERSION_CONFLICT` whose sources changed after the preview (`B04-L1-06`). */
export const CLIENT_JOURNEY_CONFLICT_REASONS = {
  sourcesChanged: "sources_changed",
} as const;

const identifierSchema = z.string().min(1, "Choose a value.").max(128, "Use at most 128 characters.");

const calendarDateSchema = z.string().refine(isCalendarDate, "Use a calendar date in the form YYYY-MM-DD.");

const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** An internal record reference: id and display name (never an email). */
const refSchema = z.strictObject({ id: z.string().min(1), name: z.string() });

function draftText(max: number) {
  return z.string().trim().max(max, `Use at most ${max} characters.`);
}

function requiredText(max: number, message: string) {
  return z.string().trim().min(1, message).max(max, `Use at most ${max} characters.`);
}

function snapshotText(max: number) {
  return z.string().min(1).max(max);
}

// The shared package compiles against ES2023 only; the WHATWG `URL` parser
// exists in workerd, Node 24 and browsers.
interface WhatwgUrlPlatform {
  readonly URL: new (input: string) => { readonly protocol: string; readonly username: string; readonly password: string; readonly hostname: string };
}

/** True when the WHATWG parser accepts `value` as an `https:` URL with a host and no credentials. */
function parsesAsHttpsUrl(value: string): boolean {
  // ASCII control characters are outside `\s`; the parser would strip some of them silently.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  try {
    const parsed = new (globalThis as unknown as WhatwgUrlPlatform).URL(value);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * An absolute `https:` URL without credentials, whitespace or control
 * characters that the WHATWG `URL` parser accepts, so a renderer can always
 * read its host. Plain text in the renderer; only `https:` deliverable links
 * ever become an `href`.
 */
export const clientLinkUrlSchema = z
  .string()
  .trim()
  .max(CLIENT_LINK_URL_MAX_LENGTH, `Use at most ${CLIENT_LINK_URL_MAX_LENGTH} characters.`)
  .regex(/^https:\/\/[^\s/?#@\\]+(?:[/?#][^\s\\]*)?$/, "Use an https:// link.")
  .refine(parsesAsHttpsUrl, "Use an https:// link.");

export const clientAssetIdSchema = z.string().regex(CLIENT_ASSET_ID_PATTERN);

/** Reporting period of a publication (WIB calendar dates, start on or before end). */
export const clientReportingPeriodSchema = z
  .strictObject({ start: calendarDateSchema, end: calendarDateSchema })
  .refine((period) => period.start <= period.end, { path: ["end"], message: "The period cannot end before it starts." });

function jsonLength(value: unknown): number {
  return JSON.stringify(value).length;
}

// ---------------------------------------------------------------------------
// Shared client draft (`B04-L2-02`): plain text only, never HTML; an
// incomplete draft is allowed (publish validates completeness through
// `clientSnapshotSchema`). The whole draft is sent on every save.

export const CLIENT_NEXT_ACTION_OWNERS = ["none", "client", "agency"] as const;
export type ClientNextActionOwner = (typeof CLIENT_NEXT_ACTION_OWNERS)[number];

export const clientDraftMilestoneSchema = z.strictObject({
  milestoneId: identifierSchema,
  /** Client-facing title; empty falls back to nothing (the publish step requires one for visible rows). */
  publicTitle: draftText(CLIENT_MILESTONE_TITLE_MAX_LENGTH),
  /** Hiding a milestone never changes the progress denominator (`B04-L2-03`). */
  visible: z.boolean(),
});

export const clientDraftDeliverableSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("file"),
    /** A png/jpeg/webp/pdf revision pinned by non-withdrawn evidence of this project (`B04-L2-07`). */
    fileRevisionId: identifierSchema,
    title: draftText(CLIENT_DELIVERABLE_TITLE_MAX_LENGTH),
    /** Required for images at publish. */
    altText: draftText(CLIENT_ALT_TEXT_MAX_LENGTH),
  }),
  z.strictObject({
    kind: z.literal("link"),
    url: clientLinkUrlSchema,
    title: draftText(CLIENT_DELIVERABLE_TITLE_MAX_LENGTH),
  }),
]);
export type ClientDraftDeliverable = z.infer<typeof clientDraftDeliverableSchema>;

export const clientJourneyDraftSchema = z
  .strictObject({
    headline: draftText(CLIENT_HEADLINE_MAX_LENGTH),
    objective: draftText(CLIENT_OBJECTIVE_MAX_LENGTH),
    latestUpdate: z.strictObject({
      summary: draftText(CLIENT_UPDATE_SUMMARY_MAX_LENGTH),
      details: draftText(CLIENT_UPDATE_DETAILS_MAX_LENGTH),
    }),
    nextAction: z.strictObject({
      owner: z.enum(CLIENT_NEXT_ACTION_OWNERS, "Choose No action, Client or Agency."),
      text: draftText(CLIENT_NEXT_ACTION_MAX_LENGTH),
      /** WIB due date, optional. */
      dueDate: calendarDateSchema.nullable(),
    }),
    /** Rendered as plain text, never as a link. */
    contact: z.strictObject({
      name: draftText(CLIENT_CONTACT_NAME_MAX_LENGTH),
      channel: draftText(CLIENT_CONTACT_CHANNEL_MAX_LENGTH),
    }),
    /** Required at publish when the computed health is `At risk` or `Off track`. */
    riskNote: draftText(CLIENT_RISK_NOTE_MAX_LENGTH),
    milestones: z
      .array(clientDraftMilestoneSchema)
      .max(CLIENT_MILESTONES_MAX, `Use at most ${CLIENT_MILESTONES_MAX} milestones.`)
      .refine((rows) => new Set(rows.map((row) => row.milestoneId)).size === rows.length, "List each milestone once."),
    deliverables: z
      .array(clientDraftDeliverableSchema)
      .max(CLIENT_DELIVERABLES_MAX, `Choose at most ${CLIENT_DELIVERABLES_MAX} deliverables.`),
    reportingPeriod: clientReportingPeriodSchema.nullable(),
  })
  .refine((draft) => jsonLength(draft) <= CLIENT_DRAFT_JSON_MAX_LENGTH, {
    message: "The draft is too long to save.",
  });
export type ClientJourneyDraftInput = z.input<typeof clientJourneyDraftSchema>;
export type ClientJourneyDraft = z.output<typeof clientJourneyDraftSchema>;

/** The draft a project shows before its first save (a fresh object per call). */
export function emptyClientJourneyDraft(): ClientJourneyDraft {
  return {
    headline: "",
    objective: "",
    latestUpdate: { summary: "", details: "" },
    nextAction: { owner: "none", text: "", dueDate: null },
    contact: { name: "", channel: "" },
    riskNote: "",
    milestones: [],
    deliverables: [],
    reportingPeriod: null,
  };
}

// ---------------------------------------------------------------------------
// Immutable publication snapshot (`B04-L1-01`, `B04-L2-03`, `B04-L2-11`):
// strict, so an unknown key fails the parse; public asset ids only, no
// internal id, file name, email or URL other than a deliverable's `https:`
// link. Progress, health and dates are computed by the server at preview and
// publish (each with its own `computedAt`), never taken from the draft.
// `contentHash()` (`client-publication`) ignores `publishedAt`, `pubVersion`
// and every `computedAt`.

export const CLIENT_SNAPSHOT_SCHEMA_VERSION = 1;

/** Client-facing milestone stages (docs/spec/05 §Information architecture). */
export const CLIENT_MILESTONE_STATUSES = ["completed", "active", "upcoming", "blocked"] as const;
export type ClientMilestoneStatus = (typeof CLIENT_MILESTONE_STATUSES)[number];

/** Finite progress is a whole percent rounded down, so a partly verified scope never shows 100 %. */
export const CLIENT_PROGRESS_ROUNDING = "floor_whole_percent";

export const clientSnapshotProgressSchema = z.discriminatedUnion("reportingMode", [
  z
    .strictObject({
      reportingMode: z.literal("finite"),
      /** `null` before the first baseline: stages without a percentage ("Progress basis not set yet"). */
      basis: z
        .strictObject({
          baselineVersion: z.number().int().min(1),
          /** Every agreed milestone of that baseline, visible or not ("Progress covers all N agreed milestones"). */
          milestoneCount: z.number().int().min(1).max(CLIENT_MILESTONES_MAX),
        })
        .nullable(),
      percent: z.number().int().min(0).max(100).nullable(),
      rounding: z.literal(CLIENT_PROGRESS_ROUNDING),
      computedAt: utcInstantSchema,
    })
    .refine((progress) => (progress.basis === null) === (progress.percent === null), {
      path: ["percent"],
      message: "A percentage needs a progress basis, and a basis needs a percentage.",
    }),
  z.strictObject({
    reportingMode: z.literal("retainer"),
    /** Period KPI targets vs approved actuals; no `0–100 %` bar (DEC-024). */
    kpis: z
      .array(
        z
          .strictObject({
            name: snapshotText(PERIOD_KPI_NAME_MAX_LENGTH),
            periodStart: calendarDateSchema,
            periodEnd: calendarDateSchema,
            target: z.number(),
            /** A missing actual is `Unknown`, never `0`. */
            actual: z.union([z.number(), z.literal("Unknown")]),
            unit: z.string().max(PERIOD_KPI_UNIT_MAX_LENGTH),
            measurementSource: z.string().max(PERIOD_KPI_SOURCE_MAX_LENGTH),
          })
          .refine((kpi) => kpi.periodStart <= kpi.periodEnd, { path: ["periodEnd"] }),
      )
      .max(CLIENT_PERIOD_KPIS_MAX),
    computedAt: utcInstantSchema,
  }),
]);
export type ClientSnapshotProgress = z.infer<typeof clientSnapshotProgressSchema>;

/** Effective health frozen at publish; `null` for a `completed` or `canceled` project (no live health). */
export const clientSnapshotHealthSchema = z
  .strictObject({
    state: z.enum(PROJECT_HEALTH_STATES),
    riskNote: snapshotText(CLIENT_RISK_NOTE_MAX_LENGTH).nullable(),
    computedAt: utcInstantSchema,
  })
  .refine((health) => !(health.state === "at_risk" || health.state === "off_track") || health.riskNote !== null, {
    path: ["riskNote"],
    message: "At risk and Off track need a risk note.",
  });

/**
 * A published deliverable. `available` is `true` in every stored payload; the
 * public route sets it `false` for a withdrawn deliverable or a tombstoned
 * file before rendering, so the page shows "This file is no longer available".
 */
export const clientSnapshotDeliverableSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("image"),
    assetId: clientAssetIdSchema,
    title: snapshotText(CLIENT_DELIVERABLE_TITLE_MAX_LENGTH),
    altText: snapshotText(CLIENT_ALT_TEXT_MAX_LENGTH),
    available: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("pdf"),
    assetId: clientAssetIdSchema,
    title: snapshotText(CLIENT_DELIVERABLE_TITLE_MAX_LENGTH),
    available: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("link"),
    assetId: clientAssetIdSchema,
    title: snapshotText(CLIENT_DELIVERABLE_TITLE_MAX_LENGTH),
    url: clientLinkUrlSchema,
    available: z.boolean(),
  }),
]);
export type ClientSnapshotDeliverable = z.infer<typeof clientSnapshotDeliverableSchema>;

export const clientSnapshotNextActionSchema = z.union([
  z.strictObject({ owner: z.literal("none") }),
  z.strictObject({
    owner: z.enum(["client", "agency"]),
    text: snapshotText(CLIENT_NEXT_ACTION_MAX_LENGTH),
    dueDate: calendarDateSchema.nullable(),
  }),
]);

export const clientSnapshotSchema = z
  .strictObject({
    schemaVersion: z.literal(CLIENT_SNAPSHOT_SCHEMA_VERSION),
    pubVersion: z.number().int().min(1),
    publishedAt: utcInstantSchema,
    headline: snapshotText(CLIENT_HEADLINE_MAX_LENGTH),
    objective: z.string().max(CLIENT_OBJECTIVE_MAX_LENGTH),
    lifecycle: z.enum(PROJECT_LIFECYCLES),
    /** Public project dates: WIB calendar dates, never shifted to an instant. */
    schedule: z.strictObject({ startDate: calendarDateSchema.nullable(), targetDate: calendarDateSchema.nullable() }),
    reportingPeriod: clientReportingPeriodSchema.nullable(),
    timeZone: z.literal(WIB_TIME_ZONE),
    health: clientSnapshotHealthSchema.nullable(),
    progress: clientSnapshotProgressSchema,
    /** Visible milestones in plan order. */
    milestones: z
      .array(
        z.strictObject({
          title: snapshotText(CLIENT_MILESTONE_TITLE_MAX_LENGTH),
          status: z.enum(CLIENT_MILESTONE_STATUSES),
          targetDate: calendarDateSchema.nullable(),
        }),
      )
      .max(CLIENT_MILESTONES_MAX),
    latestUpdate: z
      .strictObject({
        summary: snapshotText(CLIENT_UPDATE_SUMMARY_MAX_LENGTH),
        details: z.string().max(CLIENT_UPDATE_DETAILS_MAX_LENGTH),
      })
      .nullable(),
    deliverables: z.array(clientSnapshotDeliverableSchema).max(CLIENT_DELIVERABLES_MAX),
    nextAction: clientSnapshotNextActionSchema,
    contact: z
      .strictObject({
        name: snapshotText(CLIENT_CONTACT_NAME_MAX_LENGTH),
        channel: z.string().max(CLIENT_CONTACT_CHANNEL_MAX_LENGTH),
      })
      .nullable(),
    /** Earlier non-withdrawn publications, newest first; withdrawn ones are filtered again at read time. */
    releaseLog: z
      .array(
        z.strictObject({
          version: z.number().int().min(1),
          publishedAt: utcInstantSchema,
          headline: snapshotText(CLIENT_HEADLINE_MAX_LENGTH),
          summary: z.string().max(CLIENT_UPDATE_SUMMARY_MAX_LENGTH),
        }),
      )
      .max(CLIENT_RELEASE_LOG_MAX),
  })
  .superRefine((snapshot, context) => {
    const assetIds = snapshot.deliverables.map((deliverable) => deliverable.assetId);
    if (new Set(assetIds).size !== assetIds.length) {
      context.addIssue({ code: "custom", path: ["deliverables"], message: "Each deliverable needs its own asset id." });
    }
    if (snapshot.releaseLog.some((entry) => entry.version >= snapshot.pubVersion)) {
      context.addIssue({ code: "custom", path: ["releaseLog"], message: "The release log lists earlier versions only." });
    }
    if (jsonLength(snapshot) > CLIENT_PAYLOAD_JSON_MAX_LENGTH) {
      context.addIssue({ code: "custom", path: [], message: "The publication is too large." });
    }
  });
export type ClientSnapshot = z.output<typeof clientSnapshotSchema>;

// ---------------------------------------------------------------------------
// `/api/v1/projects/:projectId/client*` (TASK-100). Every write sends the
// version of the root it changes (`client_journey`, or `project` for archive,
// unarchive and cadence) and an `Idempotency-Key` header.

/** `computePublicationFreshness()` at read time (`B04-L2-04`). */
export const clientFreshnessSchema = z.strictObject({
  state: z.enum(["current", "awaiting_update"]),
  daysSincePublication: z.number().int().min(0),
  cadenceDays: z.number().int().min(1),
  label: z.string().min(1).nullable(),
});
export type ClientFreshness = z.infer<typeof clientFreshnessSchema>;

export const EXTERNAL_APPROVAL_CHANNELS = ["whatsapp", "email", "meeting", "other"] as const;
export type ExternalApprovalChannel = (typeof EXTERNAL_APPROVAL_CHANNELS)[number];

const withdrawalViewSchema = z.strictObject({
  reason: z.string().min(1),
  withdrawnAt: utcInstantSchema,
  withdrawnBy: refSchema,
});

/** A recorded external approval as `UI-10` lists it; the recorder is shown apart from the claimed approver. */
export const clientExternalApprovalSchema = z.strictObject({
  id: z.string().min(1),
  /** Public deliverable id, or `null` for the whole publication. */
  assetId: clientAssetIdSchema.nullable(),
  approverName: z.string().min(1),
  channel: z.enum(EXTERNAL_APPROVAL_CHANNELS),
  evidenceReference: z.string().min(1),
  approvedOn: calendarDateSchema,
  note: z.string().min(1).nullable(),
  recordedBy: refSchema,
  recordedAt: utcInstantSchema,
});
export type ClientExternalApproval = z.infer<typeof clientExternalApprovalSchema>;

export const CLIENT_PUBLICATION_STATUSES = ["current", "superseded", "withdrawn"] as const;
export type ClientPublicationStatus = (typeof CLIENT_PUBLICATION_STATUSES)[number];

/** One publication in the internal history (`UI-10`); internal ids are fine here, never on `/p/*`. */
export const clientPublicationSummarySchema = z.strictObject({
  id: z.string().min(1),
  pubVersion: z.number().int().min(1),
  publishedAt: utcInstantSchema,
  publishedBy: refSchema,
  changeNote: z.string().min(1).nullable(),
  contentHash: sha256HexSchema,
  status: z.enum(CLIENT_PUBLICATION_STATUSES),
  withdrawal: withdrawalViewSchema.nullable(),
  deliverables: z
    .array(
      z.strictObject({
        assetId: clientAssetIdSchema,
        kind: z.enum(["image", "pdf", "link"]),
        title: z.string().min(1),
        withdrawal: withdrawalViewSchema.nullable(),
      }),
    )
    .max(CLIENT_DELIVERABLES_MAX),
  approvals: z.array(clientExternalApprovalSchema),
});
export type ClientPublicationSummary = z.infer<typeof clientPublicationSummarySchema>;

/** `GET /api/v1/projects/:projectId/client`. */
export const clientJourneyResponseSchema = z.strictObject({
  ok: z.literal(true),
  journey: z.strictObject({
    /** The saved draft, or `emptyClientJourneyDraft()` before the first save. */
    draft: clientJourneyDraftSchema,
    /** `client_journey.version`; `null` before the first save. */
    draftVersion: z.number().int().min(1).nullable(),
    currentPublicationId: z.string().min(1).nullable(),
    lastPublishedAt: utcInstantSchema.nullable(),
    /** Freshness of the current publication; `null` while nothing is current. */
    freshness: clientFreshnessSchema.nullable(),
    archivedAt: utcInstantSchema.nullable(),
    /** Newest first, at most `CLIENT_HISTORY_MAX`. */
    history: z.array(clientPublicationSummarySchema).max(CLIENT_HISTORY_MAX),
    allowedActions: clientJourneyAllowedActionsSchema,
  }),
});
export type ClientJourneyResponse = z.infer<typeof clientJourneyResponseSchema>;

/** `PUT …/client/draft`: the whole draft; `expectedVersion` is `null` only on the first save. */
export const saveClientDraftRequestSchema = z.strictObject({
  draft: clientJourneyDraftSchema,
  expectedVersion: expectedVersionSchema.nullable(),
});
export type SaveClientDraftInput = z.input<typeof saveClientDraftRequestSchema>;
export type SaveClientDraftRequest = z.output<typeof saveClientDraftRequestSchema>;

export const saveClientDraftResponseSchema = z.strictObject({
  ok: z.literal(true),
  draft: clientJourneyDraftSchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type SaveClientDraftResponse = z.infer<typeof saveClientDraftResponseSchema>;

/**
 * `GET …/client/preview`: preview-mode HTML of the snapshot the draft would
 * publish now, with the draft version and source signature to publish against.
 */
export const clientPreviewResponseSchema = z.strictObject({
  ok: z.literal(true),
  html: z.string().min(1),
  draftVersion: z.number().int().min(1),
  sourceSignature: z.string().min(1).max(CLIENT_SOURCE_SIGNATURE_MAX_LENGTH),
  contentHash: sha256HexSchema,
});
export type ClientPreviewResponse = z.infer<typeof clientPreviewResponseSchema>;

/** `GET …/client/deliverable-candidates`: internal, session-gated picker rows (`B04-L2-07`). */
export const deliverableCandidatesResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z
    .array(
      z.strictObject({
        fileRevisionId: z.string().min(1),
        fileId: z.string().min(1),
        fileName: z.string().min(1),
        kind: z.enum(["image", "pdf"]),
        revisionNumber: z.number().int().min(1),
        task: refSchema,
        addedAt: utcInstantSchema,
      }),
    )
    .max(DELIVERABLE_CANDIDATES_MAX),
});
export type DeliverableCandidatesResponse = z.infer<typeof deliverableCandidatesResponseSchema>;

/** `POST …/client/publications`. */
export const publishClientJourneyRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  expectedSourceSignature: z.string().min(1).max(CLIENT_SOURCE_SIGNATURE_MAX_LENGTH),
  changeNote: requiredText(CLIENT_CHANGE_NOTE_MAX_LENGTH, "Enter a change note.").optional(),
});
export type PublishClientJourneyInput = z.input<typeof publishClientJourneyRequestSchema>;
export type PublishClientJourneyRequest = z.output<typeof publishClientJourneyRequestSchema>;

/** `POST …/publications/:publicationId/withdraw` and `…/assets/:assetId/withdraw` (never owner-gated). */
export const withdrawClientPublicationRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: requiredText(CLIENT_WITHDRAWAL_REASON_MAX_LENGTH, "Enter a reason."),
});
export type WithdrawClientPublicationInput = z.input<typeof withdrawClientPublicationRequestSchema>;
export type WithdrawClientPublicationRequest = z.output<typeof withdrawClientPublicationRequestSchema>;

/** `POST …/publications/:publicationId/approvals` (`B04-L2-10`). */
export const recordExternalApprovalRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  assetId: clientAssetIdSchema.optional(),
  approverName: requiredText(EXTERNAL_APPROVER_NAME_MAX_LENGTH, "Enter who approved."),
  channel: z.enum(EXTERNAL_APPROVAL_CHANNELS, "Choose WhatsApp, Email, Meeting or Other."),
  evidenceReference: requiredText(EXTERNAL_APPROVAL_EVIDENCE_MAX_LENGTH, "Enter an evidence reference."),
  /** WIB date; not in the future and not before the publication date (checked by the service). */
  approvedOn: calendarDateSchema,
  note: requiredText(EXTERNAL_APPROVAL_NOTE_MAX_LENGTH, "Enter a note.").optional(),
});
export type RecordExternalApprovalInput = z.input<typeof recordExternalApprovalRequestSchema>;
export type RecordExternalApprovalRequest = z.output<typeof recordExternalApprovalRequestSchema>;

/** Publish, withdraw and approval writes (and their replays): the publication now, the journey version, the mutation id. */
export const clientPublicationCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  publication: clientPublicationSummarySchema,
  version: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type ClientPublicationCommandResponse = z.infer<typeof clientPublicationCommandResponseSchema>;

// ---------------------------------------------------------------------------
// `/api/v1/projects/:projectId/share-links`, `…/archive`, `…/unarchive`,
// `…/publication-cadence` (TASK-101). A token is returned once, in the create
// response only; lists never carry it.

/** Display state: `expired` is an `active` row past `expiresAt`. */
export const SHARE_LINK_VIEW_STATUSES = ["active", "expired", "revoked"] as const;
export type ShareLinkViewStatus = (typeof SHARE_LINK_VIEW_STATUSES)[number];

export const shareLinkSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().min(1),
  status: z.enum(SHARE_LINK_VIEW_STATUSES),
  createdAt: utcInstantSchema,
  createdBy: refSchema,
  expiresAt: utcInstantSchema.nullable(),
  finalHandover: z.boolean(),
  /** The version a `Final Handover` link serves; `null` for every other link. */
  pinnedPubVersion: z.number().int().min(1).nullable(),
  revokedAt: utcInstantSchema.nullable(),
  version: z.number().int().min(1),
});
export type ShareLinkView = z.infer<typeof shareLinkSchema>;

export const shareLinkListResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(shareLinkSchema),
  activeCount: z.number().int().min(0).max(SHARE_LINK_ACTIVE_MAX),
});
export type ShareLinkListResponse = z.infer<typeof shareLinkListResponseSchema>;

/** `POST …/share-links`: optional expiry in whole days (none by default). */
export const createShareLinkRequestSchema = z.strictObject({
  label: requiredText(SHARE_LINK_LABEL_MAX_LENGTH, "Enter a label."),
  expiryDays: z
    .number("Use whole days.")
    .int("Use whole days.")
    .min(1, "Use at least 1 day.")
    .max(SHARE_LINK_EXPIRY_DAYS_MAX, `Use at most ${SHARE_LINK_EXPIRY_DAYS_MAX} days.`)
    .optional(),
});
export type CreateShareLinkInput = z.input<typeof createShareLinkRequestSchema>;
export type CreateShareLinkRequest = z.output<typeof createShareLinkRequestSchema>;

/** `201` of a create: the only response that carries the token and its `/p/<token>` path. */
export const createShareLinkResponseSchema = z.strictObject({
  ok: z.literal(true),
  link: shareLinkSchema,
  token: z.string().regex(SHARE_LINK_TOKEN_PATTERN),
  path: z.string().regex(/^\/p\/[A-Za-z0-9_-]{43}$/),
  mutationId: z.string().min(1),
});
export type CreateShareLinkResponse = z.infer<typeof createShareLinkResponseSchema>;

/** `POST …/share-links/:linkId/revoke`. */
export const revokeShareLinkRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  reason: requiredText(SHARE_LINK_REVOKE_REASON_MAX_LENGTH, "Enter a reason.").optional(),
});
export type RevokeShareLinkInput = z.input<typeof revokeShareLinkRequestSchema>;
export type RevokeShareLinkRequest = z.output<typeof revokeShareLinkRequestSchema>;

export const shareLinkCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  link: shareLinkSchema,
  mutationId: z.string().min(1),
});
export type ShareLinkCommandResponse = z.infer<typeof shareLinkCommandResponseSchema>;

/** `POST …/share-links/revocations`: every active link of the project in one batch. */
export const revokeAllShareLinksRequestSchema = z.strictObject({
  reason: requiredText(SHARE_LINK_REVOKE_REASON_MAX_LENGTH, "Enter a reason.").optional(),
});
export type RevokeAllShareLinksRequest = z.output<typeof revokeAllShareLinksRequestSchema>;

export const revokeAllShareLinksResponseSchema = z.strictObject({
  ok: z.literal(true),
  revokedCount: z.number().int().min(0).max(SHARE_LINK_ACTIVE_MAX),
  mutationId: z.string().min(1),
});
export type RevokeAllShareLinksResponse = z.infer<typeof revokeAllShareLinksResponseSchema>;

/**
 * `POST /api/v1/projects/:projectId/archive` (`B04-L2-09`): revokes every
 * active link unless `finalHandover` retains one, pinned to the current
 * publication, expiring after `expiryDays` (default 30, at most 90).
 */
export const archiveProjectRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
  finalHandover: z
    .strictObject({
      linkId: identifierSchema,
      expiryDays: z
        .number("Use whole days.")
        .int("Use whole days.")
        .min(1, "Use at least 1 day.")
        .max(FINAL_HANDOVER_MAX_DAYS, `Use at most ${FINAL_HANDOVER_MAX_DAYS} days.`)
        .default(FINAL_HANDOVER_DEFAULT_DAYS),
    })
    .optional(),
});
export type ArchiveProjectInput = z.input<typeof archiveProjectRequestSchema>;
export type ArchiveProjectRequest = z.output<typeof archiveProjectRequestSchema>;

export const archiveProjectResponseSchema = projectCommandResponseSchema.extend({
  revokedLinkCount: z.number().int().min(0).max(SHARE_LINK_ACTIVE_MAX),
  finalHandoverLink: shareLinkSchema.nullable(),
});
export type ArchiveProjectResponse = z.infer<typeof archiveProjectResponseSchema>;

/** `POST …/unarchive`: clears the stamp and reactivates nothing (`projectCommandResponseSchema`). */
export const unarchiveProjectRequestSchema = z.strictObject({
  expectedVersion: expectedVersionSchema,
});
export type UnarchiveProjectRequest = z.output<typeof unarchiveProjectRequestSchema>;

/** `PUT …/publication-cadence` (`projectCommandResponseSchema`). */
export const publicationCadenceRequestSchema = z.strictObject({
  cadenceDays: z
    .number("Use whole days.")
    .int("Use whole days.")
    .min(1, "Use at least 1 day.")
    .max(PUBLICATION_CADENCE_DAYS_MAX, `Use at most ${PUBLICATION_CADENCE_DAYS_MAX} days.`),
  expectedVersion: expectedVersionSchema,
});
export type PublicationCadenceRequest = z.output<typeof publicationCadenceRequestSchema>;
