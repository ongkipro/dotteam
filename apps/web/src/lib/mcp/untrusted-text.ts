// Untrusted text in tool results (`B05-L2-03`, AC-INT-08): every string a
// person or an outside system can write is returned as data with its source,
// never as bare text a model could read as an instruction. The rule fails
// safe: a string is marked unless its field is a known system value, so a new
// free-text field is marked before anyone remembers it.

/** The record a piece of text belongs to; `authorId` and `at` are null when the record does not name them. */
export interface TextSource {
  resourceType: string;
  resourceId: string | null;
  authorId: string | null;
  at: string | null;
}

export interface UntrustedText {
  untrustedContent: true;
  source: TextSource;
  text: string;
}

/** Fields that only ever hold ids, enums, dates or server-made tokens. */
const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "actorRole",
  "archived",
  "basis",
  "contentHash",
  "contentType",
  "date",
  "effective",
  "fromStatus",
  "group",
  "health",
  "id",
  "kind",
  "lifecycle",
  "mutationId",
  "nextCursor",
  "periodEnd",
  "periodStart",
  "reportingMode",
  "role",
  "scopes",
  "sourceSignature",
  "status",
  "timeZone",
  "toStatus",
  "today",
  "transitions",
  "edit",
  "weekEnd",
  "weekStart",
]);
const SYSTEM_FIELD_SUFFIX = /(?:Id|Ids|At|Date)$/;
/** A system value is one token; prose under a system field name is still marked. */
const TOKEN_PATTERN = /^\S+$/;

/** The record type a nested object or list holds, by field name. */
const RESOURCE_TYPE_OF_FIELD: Readonly<Record<string, string>> = {
  assignment: "comment_assignment",
  blocker: "blocker",
  blockers: "blocker",
  checkin: "daily_checkin",
  checklist: "checklist_item",
  comment: "comment",
  completedTasks: "task",
  custodyTeam: "team",
  evidence: "task_evidence",
  file: "file",
  handovers: "handover",
  history: "health_override",
  milestone: "milestone",
  milestones: "milestone",
  nextMilestone: "milestone",
  override: "health_override",
  periodKpis: "period_kpi",
  project: "project",
  projects: "project",
  receivingTeam: "team",
  replies: "comment",
  sendingTeam: "team",
  staleProjects: "project",
  task: "task",
  tasks: "task",
  team: "team",
  teams: "team",
  update: "project_update",
  updates: "project_update",
  // People: the text is the person's own display name (or the caller's email).
  actor: "member",
  addedBy: "member",
  assignedBy: "member",
  assignee: "member",
  author: "member",
  completedBy: "member",
  createdBy: "member",
  members: "member",
  mentions: "member",
  owner: "member",
  raisedBy: "member",
  resolvedBy: "member",
  reviewer: "member",
  user: "member",
  verifiedBy: "member",
};

const AUTHOR_FIELDS = ["author", "createdBy", "addedBy", "raisedBy", "actor", "assignedBy"] as const;
const TIME_FIELDS = ["updatedAt", "createdAt", "recordedAt", "postedAt"] as const;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function idOf(value: unknown): string | null {
  return isObject(value) ? text(value.id) : null;
}

/** The source of the strings directly inside `value`; an object without an id of its own is part of `parent`. */
function sourceOf(value: JsonObject, field: string | null, parent: TextSource): TextSource {
  const typed = field !== null && Object.hasOwn(RESOURCE_TYPE_OF_FIELD, field) ? RESOURCE_TYPE_OF_FIELD[field] : undefined;
  const ownId = text(value.id) ?? text(value.taskId) ?? text(value.fileId);
  const at = text(TIME_FIELDS.map((name) => value[name]).find((time) => typeof time === "string"));
  if (typed === undefined && ownId === null) {
    return { ...parent, at: at ?? parent.at };
  }
  const resourceType = typed ?? parent.resourceType;
  const author = AUTHOR_FIELDS.map((name) => idOf(value[name])).find((id) => id !== null) ?? null;
  return {
    resourceType,
    resourceId: ownId,
    authorId: resourceType === "daily_checkin" ? idOf(value.user) : author,
    at,
  };
}

/** Text that belongs to another record or another author than the object it sits in. */
function fieldSource(value: JsonObject, field: string, own: TextSource): TextSource {
  switch (field) {
    case "projectName":
      return { resourceType: "project", resourceId: text(value.projectId), authorId: null, at: null };
    case "resolutionReason":
      return { ...own, authorId: idOf(value.resolvedBy), at: text(value.resolvedAt) };
    // The assignment row does not say who reopened it.
    case "reopenReason":
      return { ...own, authorId: null };
    default:
      return own;
  }
}

function mark(value: unknown, field: string | null, source: TextSource): unknown {
  if (typeof value === "string") {
    const system = field !== null && (SYSTEM_FIELDS.has(field) || SYSTEM_FIELD_SUFFIX.test(field));
    return system && TOKEN_PATTERN.test(value)
      ? value
      : ({ untrustedContent: true, source, text: value } satisfies UntrustedText);
  }
  if (Array.isArray(value)) {
    return value.map((item) => mark(item, field, source));
  }
  if (isObject(value)) {
    const own = sourceOf(value, field, source);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mark(item, key, fieldSource(value, key, own))]));
  }
  return value;
}

/** `body` with every free-text string marked; `root` names the record the body is about. */
export function markUntrustedText(body: object, root: { type: string; id: string | null }): JsonObject {
  const source: TextSource = { resourceType: root.type, resourceId: root.id, authorId: null, at: null };
  return mark(body, null, source) as JsonObject;
}
