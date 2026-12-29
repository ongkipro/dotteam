import {
  ACTIVITY_PROJECT_RESOURCE_TYPES,
  ACTIVITY_RESOURCE_TYPES,
  ACTIVITY_TRANSPORTS,
  type ActivityItem,
  type ActivityListQuery,
  type ActivityResourceType,
  type ActivityTransport,
} from "@dotteam/shared/contracts/activity";
import {
  HANDOVER_STATUS_LABELS,
  isCalendarDate,
  isInstant,
  PROJECT_HEALTH_LABELS,
  PROJECT_LIFECYCLE_LABELS,
  ROLE_LABELS,
  TASK_STATUS_LABELS,
  toWibCalendarDate,
  type OrgRole,
} from "@dotteam/shared";
import { ApiError } from "../../api/client";
import { formatCalendarDate, formatWibInstant } from "../../lib/format";
import { activityActionTemplate } from "./activity-actions";

// Pure display, filter, grouping, and link helpers for Settings > Activity
// (`ui.activity-log`, TASK-131). Dates format exclusively through `lib/format`
// and by field name (never sniffing text titles); enums reuse shared labels.

export type ActivityRole = "owner" | "director" | "cto";

/** Explicit search state so TanStack Router clears dropped/invalid keys instead of merging raw search. */
export interface ActivitySearchState {
  transport: ActivityTransport | undefined;
  resourceType: ActivityResourceType | undefined;
  from: string | undefined;
  to: string | undefined;
}

export const EMPTY_ACTIVITY_SEARCH: ActivitySearchState = {
  transport: undefined,
  resourceType: undefined,
  from: undefined,
  to: undefined,
};

export const ACTIVITY_TRANSPORT_LABELS: Readonly<Record<ActivityTransport, string>> = {
  web: "Web",
  cli: "CLI",
  mcp: "MCP",
  github: "GitHub",
};

export const ACTIVITY_RESOURCE_LABELS: Readonly<Record<ActivityResourceType, string>> = {
  project: "Project",
  milestone: "Milestone",
  project_period_kpi: "Period KPI",
  task: "Task",
  task_checklist_item: "Checklist item",
  task_evidence: "Task evidence",
  blocker: "Blocker",
  comment: "Comment",
  comment_assignment: "Comment assignment",
  project_update: "Project update",
  handover: "Handover",
  client_journey: "Client journey",
  share_link: "Share link",
  github_repo_mapping: "GitHub mapping",
  member: "Member",
  team: "Team",
  invitation: "Invitation",
  user: "User",
  personal_access_token: "Access token",
  daily_checkin: "Daily check-in",
  file_object: "File",
  conversation: "Conversation",
  message: "Message",
  document: "Document",
  workflow_run: "Workflow run",
  workflow_run_step: "Workflow step",
  workflow_step_evidence: "Workflow proof",
  intake_item: "Request",
  scope_change: "Scope change",
  workspace_module: "Module",
  workflow: "Workflow",
  client: "Client",
  client_contact: "Client contact",
  export: "Export",
};

/** Record types whose events a role can actually receive from `GET /api/v1/activity`. */
export function resourceTypesForRole(role: ActivityRole): readonly ActivityResourceType[] {
  return role === "owner" ? ACTIVITY_RESOURCE_TYPES : ACTIVITY_PROJECT_RESOURCE_TYPES;
}

const WIB_TIME_ONLY = /(\d{2}:\d{2}) WIB$/;

/** `HH:mm` in WIB without the zone suffix (shown in the day heading and drawer instead). */
export function formatActivityRowTime(instant: string): string {
  const full = formatWibInstant(instant);
  return WIB_TIME_ONLY.exec(full)?.[1] ?? full;
}

const MIN_ACTIVITY_DATE_YEAR = 1970;

/** Rejects malformed dates and half-typed years (e.g. `0202-01-15`) before sending any request. */
export function isActivityFilterDate(value: string): boolean {
  return isCalendarDate(value) && Number(value.slice(0, 4)) >= MIN_ACTIVITY_DATE_YEAR;
}

/** One message for both limits: it stays true whichever date field it stands for. */
export const DATE_OUT_OF_RANGE_MESSAGE = "Choose a date from 1970 to 9999.";

/**
 * Why a filled date field cannot be used, or `null`. While `typing`, a year
 * such as `0202` is not finished yet and has no message.
 */
export function activityDateProblem(value: string, typing = false): string | null {
  if (value === "" || isActivityFilterDate(value)) return null;
  return typing && isCalendarDate(value) && Number(value.slice(0, 4)) < 1000
    ? null
    : DATE_OUT_OF_RANGE_MESSAGE;
}

const VALID_TRANSPORTS = new Set<string>(ACTIVITY_TRANSPORTS);
const VALID_RESOURCE_TYPES = new Set<string>(ACTIVITY_RESOURCE_TYPES);

/**
 * Parses URL search parameters defensively and ALWAYS returns all four keys
 * (`undefined` for invalid/inverted values) so TanStack Router overwrites bad
 * raw search entries instead of preserving them.
 */
export function parseActivitySearch(search: Record<string, unknown>): ActivitySearchState {
  const transport =
    typeof search.transport === "string" && VALID_TRANSPORTS.has(search.transport)
      ? (search.transport as ActivityTransport)
      : undefined;
  const resourceType =
    typeof search.resourceType === "string" && VALID_RESOURCE_TYPES.has(search.resourceType)
      ? (search.resourceType as ActivityResourceType)
      : undefined;
  const from =
    typeof search.from === "string" && isActivityFilterDate(search.from) ? search.from : undefined;
  const rawTo =
    typeof search.to === "string" && isActivityFilterDate(search.to) ? search.to : undefined;
  const to = rawTo !== undefined && (from === undefined || from <= rawTo) ? rawTo : undefined;

  return { transport, resourceType, from, to };
}

export function applyActivityFilterPatch(
  current: ActivityListQuery,
  patch: Partial<ActivityListQuery>,
): ActivitySearchState {
  const next: ActivityListQuery = { ...current, ...patch };
  return {
    transport: next.transport,
    resourceType: next.resourceType,
    from: next.from,
    to: next.to,
  };
}

export function hasActiveActivityFilters(filters: ActivityListQuery): boolean {
  return Boolean(filters.transport || filters.resourceType || filters.from || filters.to);
}

export interface AppliedActivityFilter {
  key: "transport" | "resourceType" | "from" | "to";
  group: string;
  label: string;
}

export function appliedActivityFilters(filters: ActivityListQuery): AppliedActivityFilter[] {
  const applied: AppliedActivityFilter[] = [];
  if (filters.transport) {
    applied.push({
      key: "transport",
      group: "Source",
      label: ACTIVITY_TRANSPORT_LABELS[filters.transport],
    });
  }
  if (filters.resourceType) {
    applied.push({
      key: "resourceType",
      group: "Record type",
      label: ACTIVITY_RESOURCE_LABELS[filters.resourceType],
    });
  }
  if (filters.from) {
    applied.push({
      key: "from",
      group: "From",
      label: `${formatCalendarDate(filters.from)} (WIB)`,
    });
  }
  if (filters.to) {
    applied.push({
      key: "to",
      group: "To",
      label: `${formatCalendarDate(filters.to)} (WIB)`,
    });
  }
  return applied;
}

export interface ActivityDayGroup {
  day: string;
  heading: string;
  items: ActivityItem[];
}

/** Groups activity items in arrival order by WIB calendar date. */
export function groupActivityByWibDay(items: readonly ActivityItem[]): ActivityDayGroup[] {
  const groups: ActivityDayGroup[] = [];
  for (const item of items) {
    const day = toWibCalendarDate(item.occurredAt);
    const current = groups.at(-1);
    if (current && current.day === day) {
      current.items.push(item);
    } else {
      groups.push({ day, heading: formatCalendarDate(day), items: [item] });
    }
  }
  return groups;
}

const INSTANT_FIELDS = new Set(["archivedAt", "expiresAt", "completedAt", "withdrawnAt", "pausedAt", "finishedAt", "decidedAt"]);
const CALENDAR_DATE_FIELDS = new Set([
  "startDate",
  "targetDate",
  "onHoldReviewDate",
  "periodStart",
  "periodEnd",
  "dueDate",
  "followUpDate",
  "approvedOnDate",
  "wibDate",
  "reviewDueDate",
  "contractStartDate",
  "contractEndDate",
]);

const REPORTING_MODE_LABELS: Readonly<Record<string, string>> = {
  finite: "Finite",
  retainer: "Retainer",
};

const PRIORITY_VALUE_LABELS: Readonly<Record<number, string>> = {
  0: "P0 Urgent",
  1: "P1 High",
  2: "P2 Normal",
  3: "P3 Low",
};

const STATUS_VALUE_LABELS: Readonly<Record<string, string>> = {
  ...TASK_STATUS_LABELS,
  ...HANDOVER_STATUS_LABELS,
  open: "Open",
  mitigating: "Mitigating",
  resolved: "Resolved",
  active: "Active",
  verified: "Verified",
  excluded: "Excluded",
  posted: "Posted",
  revoked: "Revoked",
  expired: "Expired",
  suspended: "Suspended",
  removed: "Removed",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  pending: "Pending",
  skipped: "Skipped",
  superseded: "Replaced",
  withdrawn: "Withdrawn",
  captured: "Captured",
  triage: "Triage",
  in_scope: "In scope",
  out_of_scope: "Out of scope",
  proposed: "Proposed",
  approved: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};

const KIND_LABELS: Readonly<Record<string, string>> = {
  external_url: "Link",
  file_revision: "File",
  request: "Request",
  idea: "Idea",
};

const APPROVAL_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  whatsapp: "WhatsApp",
  email: "Email",
  meeting: "Meeting",
  other: "Other",
};

const VALUE_TRANSPORT_LABELS: Readonly<Record<string, string>> = {
  web: "Web",
  cli: "CLI",
  mcp: "MCP",
  github: "GitHub",
  both: "CLI and MCP",
};

const WEBHOOK_EVENT_VALUE_LABELS: Readonly<Record<string, string>> = {
  pull_request: "Pull request",
  check_run: "Check run",
};

const WEBHOOK_EVENTS_LIST_LABELS: Readonly<Record<string, string>> = {
  pull_request: "Pull requests",
  check_run: "Check runs",
};

const GITHUB_STATE_LABELS: Readonly<Record<string, string>> = {
  open: "Open",
  closed: "Closed",
  merged: "Merged",
  passed: "Passed",
  failed: "Failed",
  pending: "Pending",
  cancelled: "Cancelled",
  skipped: "Skipped",
  neutral: "Neutral",
  timed_out: "Timed out",
  action_required: "Action required",
  stale: "Stale",
};

const PR_EXTERNAL_ID = /^pr:(\d+)$/;
const CHECK_EXTERNAL_ID = /^check:(.+)$/;

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface FormattedChangeValue {
  text: string;
  items?: readonly string[];
  muted?: boolean;
}

/** Formats one server-allowed field value strictly by field name (never sniffing free text). */
export function formatActivityChangeValue(
  field: string,
  value: ActivityItem["changes"][number]["value"],
): FormattedChangeValue {
  if (value === null) {
    return { text: "Not set", muted: true };
  }
  if (typeof value === "boolean") {
    return { text: value ? "Yes" : "No" };
  }
  if (typeof value === "number") {
    if (field === "byteSize") return { text: formatByteSize(value) };
    if (field === "priority" && Object.hasOwn(PRIORITY_VALUE_LABELS, value)) {
      return { text: PRIORITY_VALUE_LABELS[value]! };
    }
    return { text: String(value) };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { text: "None" };
    const formatted =
      field === "events" ? value.map((item) => WEBHOOK_EVENTS_LIST_LABELS[item] ?? item) : value;
    return { text: formatted.join(", "), items: formatted };
  }
  if (INSTANT_FIELDS.has(field) && isInstant(value)) {
    return { text: formatWibInstant(value) };
  }
  if (CALENDAR_DATE_FIELDS.has(field) && isCalendarDate(value)) {
    return { text: formatCalendarDate(value) };
  }
  if ((field === "fromLifecycle" || field === "lifecycle") && Object.hasOwn(PROJECT_LIFECYCLE_LABELS, value)) {
    return { text: PROJECT_LIFECYCLE_LABELS[value as keyof typeof PROJECT_LIFECYCLE_LABELS] };
  }
  if (field === "health" && Object.hasOwn(PROJECT_HEALTH_LABELS, value)) {
    return { text: PROJECT_HEALTH_LABELS[value as keyof typeof PROJECT_HEALTH_LABELS] };
  }
  if (field === "reportingMode" && Object.hasOwn(REPORTING_MODE_LABELS, value)) {
    return { text: REPORTING_MODE_LABELS[value]! };
  }
  if ((field === "fromStatus" || field === "status") && Object.hasOwn(STATUS_VALUE_LABELS, value)) {
    return { text: STATUS_VALUE_LABELS[value]! };
  }
  if (field === "role" && Object.hasOwn(ROLE_LABELS, value)) {
    return { text: ROLE_LABELS[value as OrgRole] };
  }
  if (field === "kind" && Object.hasOwn(KIND_LABELS, value)) {
    return { text: KIND_LABELS[value]! };
  }
  if (field === "channel" && Object.hasOwn(APPROVAL_CHANNEL_LABELS, value)) {
    return { text: APPROVAL_CHANNEL_LABELS[value]! };
  }
  if (field === "transport" && Object.hasOwn(VALUE_TRANSPORT_LABELS, value)) {
    return { text: VALUE_TRANSPORT_LABELS[value]! };
  }
  if (field === "event" && Object.hasOwn(WEBHOOK_EVENT_VALUE_LABELS, value)) {
    return { text: WEBHOOK_EVENT_VALUE_LABELS[value]! };
  }
  if (field === "state" && Object.hasOwn(GITHUB_STATE_LABELS, value)) {
    return { text: GITHUB_STATE_LABELS[value]! };
  }
  if (field === "externalId") {
    const pr = PR_EXTERNAL_ID.exec(value);
    if (pr) return { text: `Pull request: #${pr[1]}` };
    const check = CHECK_EXTERNAL_ID.exec(value);
    if (check) return { text: `Check run: ${check[1]}` };
  }
  return { text: value };
}

/**
 * The fields to list in the drawer. `event` is left out when the GitHub
 * reference already names its kind ("Pull request: #42").
 */
export function shownActivityChanges(item: ActivityItem): ActivityItem["changes"] {
  const reference = item.changes.find((change) => change.field === "externalId")?.value;
  const kind =
    typeof reference !== "string"
      ? null
      : PR_EXTERNAL_ID.test(reference)
        ? "pull_request"
        : CHECK_EXTERNAL_ID.test(reference)
          ? "check_run"
          : null;
  return kind === null
    ? item.changes
    : item.changes.filter((change) => !(change.field === "event" && change.value === kind));
}

/** Types whose live rows never carry a standalone `resource.label` (`EVENT_LABEL` in `activity-read.ts`). */
const TASK_PARENT_LABEL_TYPES = new Set<ActivityResourceType>([
  "blocker",
  "comment",
  "comment_assignment",
  "task_evidence",
]);
const PROJECT_PARENT_LABEL_TYPES = new Set<ActivityResourceType>(["project_update", "client_journey"]);
/**
 * Types that may have no name while they exist, so a missing one does not mean
 * deleted: only a team channel has a name, and the records of a module have
 * none while the module is off.
 */
const UNLABELLED_TYPES = new Set<ActivityResourceType>([
  "invitation",
  "daily_checkin",
  "file_object",
  "conversation",
  "message",
  "document",
  "workflow_run",
  "workflow_run_step",
  "workflow_step_evidence",
  "intake_item",
  "scope_change",
  "workflow",
  "client",
  "client_contact",
]);

export interface RecordDisplay {
  /** Name to show; `null` when this kind of record never has one. */
  name: string | null;
  /** Whose name it is: the record's own, or the task or project it belongs to. */
  source: "record" | "task" | "project";
  context: string | null;
  deleted: boolean;
}

export const DELETED_RECORD_COPY = "Name no longer available";

function parentContext(item: ActivityItem, typeLabel: string): string {
  const parts = [typeLabel];
  if (item.task !== null && item.resource.type !== "task") {
    parts.push(item.task.title);
  }
  if (item.project !== null && item.resource.type !== "project") {
    parts.push(item.project.name);
  }
  return parts.join(" · ");
}

/** Safe name and context for the record an event touched; deleted records show honest copy. */
export function recordDisplay(item: ActivityItem): RecordDisplay {
  const { type, label } = item.resource;
  const typeLabel = ACTIVITY_RESOURCE_LABELS[type];
  if (label !== null) {
    return { name: label, source: "record", context: parentContext(item, typeLabel), deleted: false };
  }
  if (TASK_PARENT_LABEL_TYPES.has(type) && item.task !== null) {
    return {
      name: item.task.title,
      source: "task",
      context: item.project !== null ? `${typeLabel} · ${item.project.name}` : typeLabel,
      deleted: false,
    };
  }
  if (PROJECT_PARENT_LABEL_TYPES.has(type) && item.project !== null) {
    return { name: item.project.name, source: "project", context: typeLabel, deleted: false };
  }
  if (UNLABELLED_TYPES.has(type)) {
    return { name: null, source: "record", context: null, deleted: false };
  }
  return { name: null, source: "record", context: parentContext(item, typeLabel), deleted: true };
}

export interface ActivitySentence {
  /** Words before the name, or the whole sentence when there is no name. */
  before: string;
  name: string | null;
  /** Words after the name. */
  after: string;
}

/**
 * What the actor did, with the name right after the noun it belongs to:
 * "archived project <name>", "raised a blocker on <task>", "posted a project
 * update for <project>". Without a name only the sentence is left.
 */
export function activitySentence(item: ActivityItem): ActivitySentence {
  const { name, source } = recordDisplay(item);
  const template = activityActionTemplate(item.action, item.resource.type);
  const [, before = "", phrase = "", after = ""] = /^(.*)\{(.+)\}(.*)$/.exec(template) ?? [];
  if (name === null) {
    return { before: `${before}${phrase}${after}`, name: null, after: "" };
  }
  const noun =
    source === "record"
      ? phrase.replace(/^an? /, "")
      : `${phrase} ${source === "task" ? "on" : "for"}`;
  return { before: `${before}${noun}`, name, after: after.trim() };
}

export type ActivityRecordLink =
  | { label: string; to: "/app/tasks/$taskId"; params: { taskId: string } }
  | { label: string; to: "/app/projects/$projectId"; params: { projectId: string } }
  | { label: string; to: "/app/projects/$projectId/timeline"; params: { projectId: string } }
  | { label: string; to: "/app/projects/$projectId/updates"; params: { projectId: string } }
  | { label: string; to: "/app/projects/$projectId/handovers"; params: { projectId: string } }
  | { label: string; to: "/app/projects/$projectId/client"; params: { projectId: string } }
  | { label: string; to: "/app/projects/$projectId/client/sharing"; params: { projectId: string } }
  | { label: string; to: "/app/teams/$teamId"; params: { teamId: string } }
  | { label: string; to: "/app/settings/integrations" }
  | { label: string; to: "/app/settings/members" };

/**
 * Typed link for the drawer footer when the record (or its parent project/task)
 * still exists and is accessible to `role`. Deleted records return `null`.
 */
export function recordLink(item: ActivityItem, role: ActivityRole): ActivityRecordLink | null {
  const { type, id, label } = item.resource;
  if (label === null && item.project === null && item.task === null) {
    return null;
  }
  switch (type) {
    case "task":
    case "task_checklist_item":
    case "task_evidence":
    case "blocker":
    case "comment":
    case "comment_assignment":
      return item.task ? { label: "Open task", to: "/app/tasks/$taskId", params: { taskId: item.task.id } } : null;
    case "project":
      return item.project
        ? { label: "Open project", to: "/app/projects/$projectId", params: { projectId: item.project.id } }
        : null;
    case "milestone":
    case "project_period_kpi":
      return item.project
        ? { label: "Open timeline", to: "/app/projects/$projectId/timeline", params: { projectId: item.project.id } }
        : null;
    case "project_update":
      return item.project
        ? { label: "Open updates", to: "/app/projects/$projectId/updates", params: { projectId: item.project.id } }
        : null;
    case "handover":
      return item.project
        ? { label: "Open handovers", to: "/app/projects/$projectId/handovers", params: { projectId: item.project.id } }
        : null;
    case "client_journey":
      return item.project
        ? { label: "Open client journey", to: "/app/projects/$projectId/client", params: { projectId: item.project.id } }
        : null;
    case "share_link":
      return item.project
        ? {
            label: "Open share links",
            to: "/app/projects/$projectId/client/sharing",
            params: { projectId: item.project.id },
          }
        : null;
    case "github_repo_mapping":
      return { label: "Open integrations", to: "/app/settings/integrations" };
    case "team":
      return label !== null ? { label: "Open team", to: "/app/teams/$teamId", params: { teamId: id } } : null;
    case "member":
      return role === "owner" ? { label: "Open members", to: "/app/settings/members" } : null;
    case "personal_access_token":
      return role === "owner" ? { label: "Open integrations", to: "/app/settings/integrations" } : null;
    case "invitation":
    case "user":
    case "daily_checkin":
    case "file_object":
    case "conversation":
    case "message":
    case "document":
    case "workflow_run":
    case "workflow_run_step":
    case "workflow_step_evidence":
    case "intake_item":
    case "scope_change":
    case "workspace_module":
    case "workflow":
    case "client":
    case "client_contact":
    case "export":
      return null;
  }
}

export function isActivityForbiddenError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** Blames connection only for offline failures (`status === 0`). */
export function activityLoadErrorDescription(error: unknown): string {
  if (error instanceof ApiError && error.status === 0) {
    return "You appear to be offline. Check your connection, then try again.";
  }
  return "The server could not complete this request. Try again shortly.";
}
