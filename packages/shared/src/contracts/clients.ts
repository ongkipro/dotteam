// Shared client directory contract (`shared.client-contracts`, TASK-196;
// AC-INT-04, DEC-020, DEC-023, DEC-025, DEC-040): the limits, refusal reasons,
// requests and responses of `/api/v1/clients` and of the client of a project.
// The directory and its contacts are for leaders (`owner`, Director, CTO);
// everybody else gets `403` there. A project reader who is no leader learns
// the name of the client and nothing else. No contract value and no amount
// (Batch 07). `clientJourney` is the public page, which this never touches.
// Web session only.
import { z } from "zod";
import { pageSchema } from "./common";
import { expectedVersionSchema } from "./milestones";
import { calendarDateSchema } from "./projects";
import {
  RESOURCE_SCOPE_NAME_MAX_LENGTH,
  resourceScopeIdSchema,
  resourceScopeLine,
  resourceScopeName,
  resourceScopeSearchTextSchema,
  resourceScopeText,
} from "./resource-scope";
import { TASK_PROJECT_CLOSED_REASON } from "./tasks";

// ---------------------------------------------------------------------------
// Limits, enums and reasons
// ---------------------------------------------------------------------------

export const CLIENT_RECORD_STATUSES = ["active", "archived"] as const;
export type ClientRecordStatus = (typeof CLIENT_RECORD_STATUSES)[number];

export const CLIENT_RECORD_NAME_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const CLIENT_RECORD_CONTRACT_REFERENCE_MAX_LENGTH = 120;
export const CLIENT_RECORD_SERVICE_PACKAGE_MAX_LENGTH = 500;
export const CLIENT_RECORD_SCOPE_SUMMARY_MAX_LENGTH = 4000;
export const CLIENT_RECORD_NOTES_MAX_LENGTH = 4000;

export const CLIENT_CONTACT_NAME_MAX_LENGTH = RESOURCE_SCOPE_NAME_MAX_LENGTH;
export const CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH = 120;
export const CLIENT_CONTACT_EMAIL_MAX_LENGTH = 254;
export const CLIENT_CONTACT_PHONE_MAX_LENGTH = 40;
/** Contacts of one client that are not removed. */
export const CLIENT_CONTACTS_MAX = 50;

/** `TRANSITION_REJECTED` refinements of a client write (`reason` in the envelope). */
export const CLIENT_RECORD_REJECTION_REASONS = {
  /** Linking or unlinking a project that is `completed`, `canceled` or archived. */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
  /** Only unarchiving, removing a contact and unlinking a project are possible. */
  archived: "CLIENT_ARCHIVED",
  notArchived: "CLIENT_NOT_ARCHIVED",
  /** Unarchiving; on create and rename a used name is an error of the field `name`. */
  nameTaken: "CLIENT_NAME_TAKEN",
} as const;
export type ClientRecordRejectionReason =
  (typeof CLIENT_RECORD_REJECTION_REASONS)[keyof typeof CLIENT_RECORD_REJECTION_REASONS];

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
const versionSchema = z.number().int().min(1);
const countSchema = z.number().int().min(0);
/** `null` when nothing had to change. */
const mutationIdSchema = z.string().min(1).nullable();

function contractDatesInOrder(client: { contractStartOn?: string | null; contractEndOn?: string | null }): boolean {
  const { contractStartOn, contractEndOn } = client;
  return typeof contractStartOn !== "string" || typeof contractEndOn !== "string" || contractStartOn <= contractEndOn;
}
const CONTRACT_DATES_ERROR = { path: ["contractEndOn"], message: "The contract cannot end before it starts." };

/** The client as a leader sees it beside a project or a request. */
export const clientRecordRefSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(CLIENT_RECORD_STATUSES),
});
export type ClientRecordRef = z.infer<typeof clientRecordRefSchema>;

/** The client as a project reader who is no leader sees it. */
export const clientRecordNameSchema = z.strictObject({ name: z.string().min(1) });
export type ClientRecordName = z.infer<typeof clientRecordNameSchema>;

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export const CLIENT_RECORD_LIST_STATUSES = [...CLIENT_RECORD_STATUSES, "all"] as const;

/** `GET /api/v1/clients` query (`limit` and `cursor` are read by the shared page request). */
export const clientRecordListQuerySchema = z.strictObject({
  status: z.enum(CLIENT_RECORD_LIST_STATUSES, "Choose active, archived or all.").default("active"),
  /** Matches the name of the client only, never a contact. */
  q: resourceScopeSearchTextSchema.optional(),
});
export type ClientRecordListQueryInput = z.input<typeof clientRecordListQuerySchema>;
export type ClientRecordListQuery = z.output<typeof clientRecordListQuerySchema>;

export const clientRecordListItemSchema = z.strictObject({
  ...clientRecordRefSchema.shape,
  servicePackage: z.string(),
  contractEndOn: calendarDateSchema.nullable(),
  contactCount: countSchema.max(CLIENT_CONTACTS_MAX),
  /** Linked projects the reader sees; nothing says that there are others. */
  projectCount: countSchema,
});
export type ClientRecordListItem = z.infer<typeof clientRecordListItemSchema>;

/** `GET /api/v1/clients`: by name, then id. */
export const clientRecordListResponseSchema = pageSchema(clientRecordListItemSchema);
export type ClientRecordListResponse = z.infer<typeof clientRecordListResponseSchema>;

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

/** A contact that is not removed; a text nobody gave is empty. */
export const clientContactSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  roleTitle: z.string(),
  email: z.string(),
  phone: z.string(),
  /** What a change or removal of this contact sends as `expectedVersion`. */
  version: versionSchema,
});
export type ClientContact = z.infer<typeof clientContactSchema>;

/** What the state of the client allows now; the server decides again on every write. */
export const clientRecordAllowedActionsSchema = z.strictObject({
  edit: z.boolean(),
  archive: z.boolean(),
  unarchive: z.boolean(),
  addContact: z.boolean(),
  editContact: z.boolean(),
  /** Also possible for an archived client. */
  removeContact: z.boolean(),
});
export type ClientRecordAllowedActions = z.infer<typeof clientRecordAllowedActionsSchema>;

export const clientRecordDetailSchema = z
  .strictObject({
    ...clientRecordRefSchema.shape,
    contractReference: z.string(),
    contractStartOn: calendarDateSchema.nullable(),
    contractEndOn: calendarDateSchema.nullable(),
    servicePackage: z.string(),
    scopeSummary: z.string(),
    notes: z.string(),
    /** By name, then id; removed contacts are in no list and no count. */
    contacts: z.array(clientContactSchema).max(CLIENT_CONTACTS_MAX),
    /** Only linked projects the reader sees; nothing says that there are others. */
    projects: z.array(
      z.strictObject({
        id: z.string().min(1),
        name: z.string().min(1),
        /** The version of the project, which unlinking sends as `expectedVersion`. */
        version: versionSchema,
        /** The reader leads the project and it is open. */
        canUnlink: z.boolean(),
      }),
    ),
    allowedActions: clientRecordAllowedActionsSchema,
    version: versionSchema,
    updatedAt: utcInstantSchema,
  })
  .refine(contractDatesInOrder, CONTRACT_DATES_ERROR)
  .refine(
    ({ status, allowedActions: { edit, archive, unarchive, addContact, editContact } }) =>
      status === "active" ? !unarchive : !(edit || archive || addContact || editContact),
    "The status of the client forbids an allowed action.",
  )
  .refine(({ contacts, allowedActions }) => !allowedActions.addContact || contacts.length < CLIENT_CONTACTS_MAX, "The client takes no more contacts.");
export type ClientRecordDetail = z.infer<typeof clientRecordDetailSchema>;

/** `GET /api/v1/clients/:clientId`. */
export const clientRecordDetailResponseSchema = z.strictObject({ ok: z.literal(true), client: clientRecordDetailSchema });
export type ClientRecordDetailResponse = z.infer<typeof clientRecordDetailResponseSchema>;

// ---------------------------------------------------------------------------
// Client commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

const clientNameSchema = resourceScopeName("Enter the name of the client.");
/** Every field but the name may be left out; a text may be empty and a date `null`. */
const optionalClientShape = {
  contractReference: resourceScopeLine(CLIENT_RECORD_CONTRACT_REFERENCE_MAX_LENGTH).optional(),
  contractStartOn: calendarDateSchema.nullable().optional(),
  contractEndOn: calendarDateSchema.nullable().optional(),
  servicePackage: resourceScopeLine(CLIENT_RECORD_SERVICE_PACKAGE_MAX_LENGTH).optional(),
  scopeSummary: resourceScopeText(CLIENT_RECORD_SCOPE_SUMMARY_MAX_LENGTH).optional(),
  notes: resourceScopeText(CLIENT_RECORD_NOTES_MAX_LENGTH).optional(),
};

/** `POST /api/v1/clients`. */
export const clientRecordCreateRequestSchema = z
  .strictObject({ name: clientNameSchema, ...optionalClientShape })
  .refine(contractDatesInOrder, CONTRACT_DATES_ERROR);
export type ClientRecordCreateRequest = z.output<typeof clientRecordCreateRequestSchema>;

/** Fields `PATCH /api/v1/clients/:clientId` can change. */
export const CLIENT_RECORD_EDITABLE_FIELDS = [
  "name",
  "contractReference",
  "contractStartOn",
  "contractEndOn",
  "servicePackage",
  "scopeSummary",
  "notes",
] as const;

/** `PATCH /api/v1/clients/:clientId`: at least one field. One date alone is compared with the stored other one by the server. */
export const clientRecordUpdateRequestSchema = z
  .strictObject({ expectedVersion: expectedVersionSchema, name: clientNameSchema.optional(), ...optionalClientShape })
  .refine((value) => CLIENT_RECORD_EDITABLE_FIELDS.some((field) => value[field] !== undefined), "Change at least one field.")
  .refine(contractDatesInOrder, CONTRACT_DATES_ERROR);
export type ClientRecordUpdateRequest = z.output<typeof clientRecordUpdateRequestSchema>;

/** Body of `POST /api/v1/clients/:clientId/archive` and `.../unarchive`. */
export const clientRecordVersionedRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type ClientRecordVersionedRequest = z.output<typeof clientRecordVersionedRequestSchema>;

/** Every client command: the client now, the version the command committed and its mutation id. */
export const clientRecordCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  client: clientRecordDetailSchema,
  version: versionSchema,
  mutationId: mutationIdSchema,
});
export type ClientRecordCommandResponse = z.infer<typeof clientRecordCommandResponseSchema>;

// ---------------------------------------------------------------------------
// Contact commands (`Idempotency-Key` header)
// ---------------------------------------------------------------------------

/** The rule of the invitation form. */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const contactNameSchema = resourceScopeName("Enter the name of the contact.");
const optionalContactShape = {
  roleTitle: resourceScopeLine(CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH).optional(),
  email: resourceScopeLine(CLIENT_CONTACT_EMAIL_MAX_LENGTH)
    .refine((email) => email === "" || EMAIL_PATTERN.test(email), "Enter a valid email address.")
    .optional(),
  phone: resourceScopeLine(CLIENT_CONTACT_PHONE_MAX_LENGTH).optional(),
};

/** `POST /api/v1/clients/:clientId/contacts`. */
export const clientContactCreateRequestSchema = z.strictObject({ name: contactNameSchema, ...optionalContactShape });
export type ClientContactCreateRequest = z.output<typeof clientContactCreateRequestSchema>;

/** Fields `PATCH /api/v1/clients/:clientId/contacts/:contactId` can change. */
export const CLIENT_CONTACT_EDITABLE_FIELDS = ["name", "roleTitle", "email", "phone"] as const;

/** `PATCH /api/v1/clients/:clientId/contacts/:contactId`: at least one field, with the version of the contact. */
export const clientContactUpdateRequestSchema = z
  .strictObject({ expectedVersion: expectedVersionSchema, name: contactNameSchema.optional(), ...optionalContactShape })
  .refine((value) => CLIENT_CONTACT_EDITABLE_FIELDS.some((field) => value[field] !== undefined), "Change at least one field.");
export type ClientContactUpdateRequest = z.output<typeof clientContactUpdateRequestSchema>;

/** `DELETE /api/v1/clients/:clientId/contacts/:contactId`, with the version of the contact. */
export const clientContactRemoveRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type ClientContactRemoveRequest = z.output<typeof clientContactRemoveRequestSchema>;

/** Adding or changing a contact: the contact now, the version the command committed and its mutation id. */
export const clientContactCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  contact: clientContactSchema,
  version: versionSchema,
  mutationId: mutationIdSchema,
});
export type ClientContactCommandResponse = z.infer<typeof clientContactCommandResponseSchema>;

/** Removing a contact, and its replay: nothing else, so no contact value. */
export const clientContactRemovalResponseSchema = z.strictObject({
  ok: z.literal(true),
  id: z.string().min(1),
  status: z.literal("removed"),
});
export type ClientContactRemovalResponse = z.infer<typeof clientContactRemovalResponseSchema>;

// ---------------------------------------------------------------------------
// The client of a project
// ---------------------------------------------------------------------------

/** `leader`: an `owner`, Director or CTO who reads the project; `staff`: any other reader of it. */
export const CLIENT_RECORD_ACCESS = ["leader", "staff"] as const;

const leaderProjectShape = {
  ok: z.literal(true),
  access: z.literal("leader"),
  /** `null` when the project has no client. */
  client: clientRecordRefSchema.nullable(),
  /** Both `false` for a leader who does not lead this project, and for a closed project. */
  allowedActions: z.strictObject({
    /** Link an active client, the first one or another. */
    link: z.boolean(),
    unlink: z.boolean(),
  }),
};
const staffProjectShape = {
  ok: z.literal(true),
  access: z.literal("staff"),
  client: clientRecordNameSchema.nullable(),
  allowedActions: z.strictObject({ link: z.literal(false), unlink: z.literal(false) }),
};
const unlinksAClient = ({ client, allowedActions }: { client: object | null; allowedActions: { unlink: boolean } }) =>
  !allowedActions.unlink || client !== null;
const NOTHING_TO_UNLINK_MESSAGE = "There is no client to unlink.";

/** `GET /api/v1/projects/:projectId/client-record`, for every reader of the project. */
export const clientRecordProjectResponseSchema = z.discriminatedUnion("access", [
  z.strictObject(leaderProjectShape).refine(unlinksAClient, NOTHING_TO_UNLINK_MESSAGE),
  z.strictObject(staffProjectShape),
]);
export type ClientRecordProjectResponse = z.infer<typeof clientRecordProjectResponseSchema>;

/** `PUT /api/v1/projects/:projectId/client-record`: an active client or `null`, with the version of the project. */
export const clientRecordLinkRequestSchema = z.strictObject({
  clientId: resourceScopeIdSchema.nullable(),
  expectedVersion: expectedVersionSchema,
});
export type ClientRecordLinkRequest = z.output<typeof clientRecordLinkRequestSchema>;

const linkedShape = {
  /** The version of the project the command committed. */
  version: versionSchema,
  mutationId: mutationIdSchema,
};
/** Linking and unlinking. A replay by somebody who is no leader any more gets the second shape. */
export const clientRecordLinkResponseSchema = z.discriminatedUnion("access", [
  z.strictObject({ ...leaderProjectShape, ...linkedShape }).refine(unlinksAClient, NOTHING_TO_UNLINK_MESSAGE),
  z.strictObject({ ...staffProjectShape, ...linkedShape }),
]);
export type ClientRecordLinkResponse = z.infer<typeof clientRecordLinkResponseSchema>;
