// Writes docs/openapi.json (OpenAPI 3.1.2) from the shared Zod contracts and
// the route registry below (`api.openapi`, TASK-122, `B05-L1-02`).
//
//   node scripts/generate-openapi.mjs            write docs/openapi.json
//   node scripts/generate-openapi.mjs --check    exit 1 when it is out of date; writes nothing
//
// A file argument replaces docs/openapi.json (the drift test uses one). A new
// Worker route needs one entry in `ROUTES`; the unit test
// `integrations-contract-routes` fails until the registry and the Worker
// agree. Schemas, the scope a token needs and the dry-run routes come from
// `packages/shared/src/contracts`, so they are never repeated here. The same
// sources give the same bytes: nothing depends on a date or on the machine.
import console from "node:console";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";

// Node runs the TypeScript contracts itself, but their relative imports have no file extension.
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^\.\.?\/.*(?<!\.\w+)$/.test(specifier) ? `${specifier}.ts` : specifier, context),
});
const SHARED_URL = new URL("../packages/shared/", import.meta.url);
const CONTRACTS_URL = new URL("src/contracts/", SHARED_URL);
const { z } = await import(new URL("node_modules/zod/index.js", SHARED_URL));

/** Every export of every contract file, by name. */
const contracts = {};
for (const file of readdirSync(CONTRACTS_URL).filter((name) => name.endsWith(".ts")).sort()) {
  for (const [name, value] of Object.entries(await import(new URL(file, CONTRACTS_URL)))) {
    // A schema name becomes a component name, so it may not mean two things.
    if (name in contracts && contracts[name] !== value) throw new Error(`two contracts export a different ${name}`);
    contracts[name] = value;
  }
}

// ---------------------------------------------------------------------------
// Routes: `METHOD /path` with the Worker's own `:param` names, then operation
// id, summary, request body, success body and options. A body is the name of a
// contract schema without `Schema`, or an OpenAPI object. Options:
//   status        success status or statuses (200)
//   query, pick   query schema, and which of its fields the route reads
//   variant       second query and success body of the same route, chosen by a constant that joins the enum of a shared field
//   page          takes `cursor` and `limit`
//   parameters    parameters without a contract
//   security      replaces the member session (plus a token where a scope opens the route)
//   errors        replaces the error statuses of a gated route
//   responses     responses besides success and errors
//   description, transports
// ---------------------------------------------------------------------------

const read = (id, summary, ok, options) => ({ id, summary, ok, ...options });
/** A command: `Idempotency-Key` and a body. */
const write = (id, summary, body, ok, options) => ({ id, summary, body, ok, key: true, ...options });
/** A command that answers 201. */
const create = (id, summary, body, ok, options) => write(id, summary, body, ok, { status: 201, ...options });
/** A write of the caller's own state: a body, no `Idempotency-Key`. */
const state = (id, summary, body, ok, options) => ({ id, summary, body, ok, ...options });
/** A write without `Idempotency-Key`; its body is empty or `{}`. */
const act = (id, summary, body, ok, options) => ({ id, summary, body, ok, optionalBody: true, ...options });

const json = (schema) => ({ "application/json": { schema } });
/** JSON object with exactly these properties, for the few bodies without a contract. */
const exactly = (properties) =>
  json({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

const PAGE = { page: true };
const PUBLIC = { security: [], errors: [] };
const FILE_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const FILE = Object.fromEntries(FILE_TYPES.map((type) => [type, {}]));
const HTML = { "text/html": { schema: { type: "string" } } };
const JSON_RPC = json({ type: "object", properties: { jsonrpc: { const: "2.0" } }, required: ["jsonrpc"] });

/** `/p/*` never says why it refuses: every refused token or file gets the same page. */
const NEUTRAL_PAGES = {
  404: { description: "Neutral page: absent, expired, revoked, archived or withdrawn.", content: HTML },
  503: { description: "Neutral page: temporarily unavailable.", content: HTML },
};

/** A create whose token exists in one response only cannot answer a repeated request with the first result. */
const shownOnce = (reason) =>
  `A repeated request is \`422\` with \`reason\` \`${reason}\`: the token is not stored, so it is never shown again.`;

/** The contract parses this limit from text, which a pattern cannot bound. */
const MESSAGE_LIMIT = {
  name: "limit",
  in: "query",
  description: "Messages in the window.",
  schema: { type: "integer", minimum: 1, maximum: contracts.MESSAGE_PAGE_LIMIT_MAX, default: contracts.MESSAGE_PAGE_LIMIT_DEFAULT },
};

/** Messages are off until the Worker variable names them; every route but the capabilities then has no answer of its own. */
const MESSAGES_OFF = "`404` while the feature is off.";
/** Every route of an optional module. */
const MODULE_OFF = "`404` while the module is off, for the owner too.";
/** Options of such a route: `more` is said before that. */
const gated = (more, options) => ({ ...options, description: more ? `${more} ${MODULE_OFF}` : MODULE_OFF });
const CSV = { "text/csv": { schema: { type: "string" } } };

const UPLOAD_BODY = {
  description:
    "The raw file: a PDF, PNG, JPEG or WebP of at most 25 MiB with an exact `Content-Length`. The type is read from the bytes, not from `Content-Type`.",
  content: { "*/*": {} },
};
const UPLOAD = {
  parameters: [
    {
      name: "filename",
      in: "query",
      required: true,
      description: "Original file name with the extension of its type.",
      schema: { type: "string", minLength: 1, maxLength: 255 },
    },
  ],
};
const UPLOADED = exactly({
  ok: { const: true },
  file: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  revision: exactly({
    id: { type: "string" },
    revisionNumber: { type: "integer", minimum: 1 },
    filename: { type: "string" },
    contentType: { enum: FILE_TYPES },
    byteSize: { type: "integer", minimum: 1 },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
  })["application/json"].schema,
});

const ROUTES = {
  Account: {
    "GET /api/v1/me": read("getMe", "The caller and their role; for a token also its scopes and expiry.", "MeResponse"),
    "GET /api/v1/me/work": read("getMyWork", "The caller's review queue and open tasks, grouped by date.", "MyWorkResponse"),
  },
  Projects: {
    "GET /api/v1/projects/summary": read("getProjectSummary", "Project counts by lifecycle and health.", "ProjectSummaryResponse", { query: "ProjectListFiltersQuery", pick: ["archived"] }),
    "GET /api/v1/projects": read("listProjects", "Projects the caller can see.", "ProjectListResponse", { query: "ProjectListFiltersQuery", ...PAGE }),
    "POST /api/v1/projects": create("createProject", "Create a draft project.", "CreateProjectRequest", "CreateProjectResponse"),
    "GET /api/v1/projects/:projectId": read("getProject", "One project.", "ProjectDetailResponse"),
    "GET /api/v1/projects/:projectId/people": read("listProjectPeople", "Active members who can see a project; names only.", "ProjectPeopleResponse", PAGE),
    "PUT /api/v1/projects/:projectId/owner": write("reassignProjectOwner", "Give a project another owner.", "ReassignProjectOwnerRequest", "ReassignProjectOwnerResponse"),
    "PUT /api/v1/projects/:projectId/teams": write("setProjectTeams", "Replace the teams of a project.", "ProjectTeamsRequest", "ProjectTeamsCommandResponse"),
    "POST /api/v1/projects/:projectId/lifecycle": write("changeProjectLifecycle", "Move a project to another lifecycle state.", "ProjectLifecycleRequest", "ProjectCommandResponse"),
    "GET /api/v1/projects/:projectId/health": read("getProjectHealth", "Health of a project now, its override and past overrides.", "ProjectHealthResponse"),
    "POST /api/v1/projects/:projectId/health/override": create("overrideProjectHealth", "Override the computed health for 7 days.", "HealthOverrideRequest", "HealthOverrideResponse"),
    "POST /api/v1/projects/:projectId/archive": write("archiveProject", "Archive a closed project and revoke its client links, except one Final Handover link.", "ArchiveProjectRequest", "ArchiveProjectResponse"),
    "POST /api/v1/projects/:projectId/unarchive": write("unarchiveProject", "Take a project out of the archive; revoked links stay revoked.", "UnarchiveProjectRequest", "ProjectCommandResponse"),
  },
  "Project plan": {
    "GET /api/v1/projects/:projectId/baselines": read("listBaselines", "Plan versions of a project, newest first.", "BaselineListResponse"),
    "POST /api/v1/projects/:projectId/baselines": create("createBaseline", "Create the first plan version, or a revision with a reason.", "CreateBaselineRequest", "BaselineCommandResponse"),
    "GET /api/v1/projects/:projectId/milestones": read("listMilestones", "Milestones and progress of a project.", "MilestoneListResponse"),
    "POST /api/v1/projects/:projectId/milestones/:milestoneId/verify": write("verifyMilestone", "Verify a milestone.", "VerifyMilestoneRequest", "MilestoneCommandResponse"),
    "PUT /api/v1/projects/:projectId/milestones/:milestoneId/tasks": write("setMilestoneTasks", "Link and unlink the tasks of a milestone.", "UpdateMilestoneTasksRequest", "MilestoneCommandResponse"),
    "POST /api/v1/projects/:projectId/period-kpis": create("createPeriodKpi", "Add a period KPI to a retainer project.", "CreatePeriodKpiRequest", "PeriodKpiCommandResponse"),
    "PATCH /api/v1/projects/:projectId/period-kpis/:kpiId": write("updatePeriodKpi", "Change a period KPI.", "UpdatePeriodKpiRequest", "PeriodKpiCommandResponse"),
  },
  Tasks: {
    "GET /api/v1/projects/:projectId/tasks": read("listProjectTasks", "Tasks of a project.", "TaskListResponse", { query: "TaskListFiltersQuery", ...PAGE }),
    "POST /api/v1/projects/:projectId/tasks": create("createTask", "Create a task in a project.", "CreateTaskFromMessageRequest", "TaskCommandResponse", { description: `\`sourceMessageId\` and \`audienceRevision\` make the task from a message: both or neither, from a web session only (a token gets \`422\`), and \`404\` while the feature is off. The caller sees the project and is a member of the message's room. \`409\` when the audience is not the confirmed one any more: read it and confirm again.` }),
    "GET /api/v1/projects/:projectId/task-audience": read("getTaskAudience", "Who would see a task made from a message, as counts, and the revision to confirm.", "TaskAudienceResponse", { query: "TaskAudienceQuery", description: `\`422\` when the project or the room has more than ${contracts.TASK_AUDIENCE_IDS_MAX} people. ${MESSAGES_OFF}` }),
    "GET /api/v1/tasks/:taskId/source": read("getTaskSource", "The message a task was made from, without its text.", "TaskSourceResponse", { description: `\`source\` is \`null\` for a task without a source and for a message the caller cannot reach alike. ${MESSAGES_OFF}` }),
    "GET /api/v1/tasks/:taskId": read("getTask", "One task with its checklist, evidence and links.", "TaskDetailResponse"),
    "PATCH /api/v1/tasks/:taskId": write("updateTask", "Change the fields of a task.", "UpdateTaskRequest", "TaskCommandResponse"),
    "PUT /api/v1/tasks/:taskId/assignee": write("assignTask", "Assign a task, or unassign it in the backlog.", "AssignTaskRequest", "TaskCommandResponse"),
    "POST /api/v1/tasks/:taskId/transitions": write("transitionTask", "Move a task to another status.", "TransitionTaskRequest", "TaskCommandResponse", { description: "A token cannot move a task to `done` or `canceled`: `403`." }),
    "GET /api/v1/tasks/:taskId/activity": read("listTaskActivity", "History of a task, newest first.", "TaskActivityResponse", PAGE),
    "POST /api/v1/tasks/:taskId/evidence": create("addTaskEvidence", "Add a link or an uploaded file as evidence.", "AddTaskEvidenceRequest", "TaskItemCommandResponse"),
    "POST /api/v1/tasks/:taskId/evidence/:evidenceId/withdraw": write("withdrawTaskEvidence", "Withdraw evidence; it stays in the history.", "WithdrawTaskEvidenceRequest", "TaskItemCommandResponse"),
    "POST /api/v1/tasks/:taskId/evidence/:evidenceId/accept": write("acceptTaskEvidence", "Accept GitHub candidate evidence, so it counts for review.", "AcceptTaskEvidenceRequest", "TaskItemCommandResponse", { description: "Owner, Director, CTO and the task's designated reviewer only, never its assignee. `409` when it was already accepted." }),
    "POST /api/v1/tasks/:taskId/checklist": create("createChecklistItem", "Add a checklist item.", "CreateChecklistItemRequest", "TaskItemCommandResponse"),
    "PATCH /api/v1/tasks/:taskId/checklist/:itemId": write("updateChecklistItem", "Change or check off a checklist item.", "UpdateChecklistItemRequest", "TaskItemCommandResponse"),
    "DELETE /api/v1/tasks/:taskId/checklist/:itemId": write("deleteChecklistItem", "Delete a checklist item.", "DeleteChecklistItemRequest", "TaskCommandResponse"),
    "GET /api/v1/projects/:projectId/dependencies": read("listProjectDependencies", "Task dependencies of a project, oldest first.", "ProjectDependencyListResponse", PAGE),
    "POST /api/v1/tasks/:taskId/dependencies": create("createTaskDependency", "Make a task wait for another task.", "CreateTaskDependencyRequest", "TaskItemCommandResponse"),
    "DELETE /api/v1/tasks/:taskId/dependencies/:dependencyId": write("deleteTaskDependency", "Remove a task dependency.", "DeleteTaskDependencyRequest", "TaskCommandResponse"),
  },
  Blockers: {
    "GET /api/v1/projects/:projectId/blockers": read("listProjectBlockers", "Blockers of a project.", "BlockerListResponse", { query: "BlockerListQuery", ...PAGE }),
    "POST /api/v1/tasks/:taskId/blockers": create("raiseBlocker", "Raise a blocker on a task.", "RaiseBlockerRequest", "BlockerCommandResponse"),
    "PATCH /api/v1/blockers/:blockerId": write("updateBlocker", "Change an open blocker.", "UpdateBlockerRequest", "BlockerCommandResponse"),
    "POST /api/v1/blockers/:blockerId/resolve": write("resolveBlocker", "Resolve a blocker for good.", "ResolveBlockerRequest", "BlockerCommandResponse"),
  },
  Comments: {
    "GET /api/v1/tasks/:taskId/comments": read("listTaskComments", "Comment threads of a task, oldest first.", "CommentListResponse", PAGE),
    "POST /api/v1/tasks/:taskId/comments": create("createTaskComment", "Comment on a task.", "CreateCommentRequest", "CreateCommentResponse"),
    "GET /api/v1/updates/:updateId/comments": read("listUpdateComments", "Comment threads of an update, oldest first.", "CommentListResponse", PAGE),
    "POST /api/v1/updates/:updateId/comments": create("createUpdateComment", "Comment on an update.", "CreateCommentRequest", "CreateCommentResponse"),
    "POST /api/v1/comments/:commentId/assign": create("assignComment", "Assign a comment to a member.", "AssignCommentRequest", "CommentAssignmentCommandResponse"),
    "POST /api/v1/comments/:commentId/assignment/acknowledge": write("acknowledgeCommentAssignment", "Acknowledge an assigned comment.", "CommentAssignmentTransitionRequest", "CommentAssignmentCommandResponse"),
    "POST /api/v1/comments/:commentId/assignment/resolve": write("resolveCommentAssignment", "Resolve an assigned comment.", "CommentAssignmentTransitionRequest", "CommentAssignmentCommandResponse"),
    "POST /api/v1/comments/:commentId/assignment/reopen": write("reopenCommentAssignment", "Reopen a resolved assignment with a reason.", "ReopenCommentAssignmentRequest", "CommentAssignmentCommandResponse"),
  },
  Updates: {
    "GET /api/v1/updates": read("listUpdates", "Posted updates of every project the caller can see.", "ProjectUpdateListResponse", PAGE),
    "GET /api/v1/updates/:updateId": read("getUpdate", "One update with its revisions.", "ProjectUpdateDetailResponse"),
    "PATCH /api/v1/updates/:updateId": write("editUpdate", "Edit a draft, or amend a posted update.", "EditUpdateRequest", "UpdateCommandResponse"),
    "POST /api/v1/updates/:updateId/post": write("postUpdate", "Post a draft update.", "PostUpdateRequest", "UpdateCommandResponse"),
    "GET /api/v1/projects/:projectId/updates": read("listProjectUpdates", "Updates of a project.", "ProjectUpdateListResponse", { query: "ProjectUpdateListQuery", ...PAGE }),
    "POST /api/v1/projects/:projectId/updates": create("createProjectUpdate", "Write a draft update for a project.", "CreateUpdateRequest", "UpdateCommandResponse"),
    "GET /api/v1/projects/:projectId/updates/suggestions": read("getUpdateSuggestions", "Completed tasks and open blockers of a period, to build an update from.", "UpdateSuggestionsResponse", { query: "UpdateSuggestionsQuery" }),
  },
  "Check-ins": {
    "GET /api/v1/checkins": read("listCheckins", "Daily check-ins of one member.", "CheckinListResponse", { query: "CheckinListQuery", ...PAGE }),
    "GET /api/v1/checkins/today": read("getTodayCheckin", "The caller's check-in of today and what it is built from.", "CheckinTodayResponse"),
    "PUT /api/v1/checkins/today": write("putTodayCheckin", "Write or amend the caller's check-in of today.", "PutCheckinRequest", "CheckinCommandResponse", { status: [200, 201], description: "`201` for a new check-in, `200` for an amended one." }),
    "GET /api/v1/checkins/missing": read("listMissingCheckins", "Members without a check-in on a working day.", "MissingCheckinsResponse", { query: "MissingCheckinsQuery" }),
  },
  Inbox: {
    "GET /api/v1/inbox": read("listInbox", "The caller's notifications of one tab, newest first.", "InboxListResponse", { query: "InboxListQuery", ...PAGE, description: "`filter=messages` leaves only items about messages, which a personal token never gets." }),
    "GET /api/v1/inbox/unread-count": read("getInboxUnreadCount", "Number of unread notifications, in total and per tab.", "InboxUnreadCountResponse"),
    "POST /api/v1/inbox/read-all": act("markInboxRead", "Mark every notification as read.", "InboxReadRequest", "InboxMarkAllReadResponse"),
    "POST /api/v1/inbox/:notificationId/read": act("markNotificationRead", "Mark one notification as read.", "InboxReadRequest", "InboxMarkReadResponse"),
  },
  Messages: {
    "GET /api/v1/conversations/capabilities": read("getConversationCapabilities", "Which message features are on; it grants nothing.", "ConversationCapabilitiesResponse", { description: "`200` also while every feature is off; `404` only on a host that is not the app's own." }),
    "GET /api/v1/conversations": read("listConversations", "Team channels and project discussions the caller can read, latest activity first.", "ConversationListResponse", { query: "ConversationListQuery", ...PAGE, description: `Without \`preview\` and \`unread\` for a channel the owner reads under oversight. ${MESSAGES_OFF}` }),
    "POST /api/v1/conversations": write("openConversation", "Open a team channel by name, or the discussion of a project.", "OpenConversationRequest", "OpenConversationResponse", { status: [200, 201], errors: [401, 403, 404, 409, 413, 422, 429, 503], description: `Owner, Director and CTO only. \`201\` for a new room; \`200\` with \`mutationId\` \`null\` for one that already existed. \`429\` above ${contracts.CONVERSATION_RATE_LIMITS.team_room_create.max} new team channels in an hour. ${MESSAGES_OFF}` }),
    "GET /api/v1/conversations/:conversationId": read("getConversation", "One room with its members and what the caller may do in it.", "ConversationDetailResponse", { description: MESSAGES_OFF }),
    "PATCH /api/v1/conversations/:conversationId": write("renameConversation", "Rename a team channel.", "RenameConversationRequest", "ConversationCommandResponse", { description: `Owner, Director and CTO only. \`422\` for a project discussion or an archived channel. ${MESSAGES_OFF}` }),
    "POST /api/v1/conversations/:conversationId/archive": write("archiveConversation", "Archive a team channel; its messages stay readable.", "ArchiveConversationRequest", "ConversationCommandResponse", { description: `Owner, Director and CTO only. \`422\` for a project discussion or an archived channel. ${MESSAGES_OFF}` }),
    "GET /api/v1/conversations/:conversationId/messages": read("listMessages", "One window of a room, or with `rootId` of a thread, oldest message first.", "MessageHistoryResponse", { query: "MessageHistoryQuery", pick: ["rootId", "before", "after", "around"], parameters: [MESSAGE_LIMIT], description: `When the owner reads a channel of a team they are not in, the read is recorded in the activity log. ${MESSAGES_OFF}` }),
    "POST /api/v1/conversations/:conversationId/messages": create("sendMessage", "Post a message in a room, or with `rootId` a reply in a thread.", "SendMessageRequest", "SendMessageResponse", { errors: [401, 403, 404, 409, 413, 422, 429, 503], description: `\`text\` is trimmed and then has 1 to ${contracts.MESSAGE_TEXT_MAX_CODE_POINTS} Unicode code points; blank text is \`422\`. \`mentionUserIds\` names at most ${contracts.MESSAGE_MENTIONS_MAX} different people, counted without duplicates; more is \`422\`. Members of the room only, the owner too. \`422\` for an archived channel, the discussion of a closed project or a mention of a person outside the room. \`429\` above ${contracts.CONVERSATION_RATE_LIMITS.message_send.max} messages in a minute in one room. ${MESSAGES_OFF}` }),
    "POST /api/v1/conversations/:conversationId/read": state("markConversationRead", "Move the caller's read position in a room forward to one of its messages.", "MessageProgressRequest", "MessageProgressResponse", { description: `Members of the room only. The position never moves back; \`lastReadSequence\` is where it is now. Threads and the inbox keep their own state. ${MESSAGES_OFF}` }),
    "POST /api/v1/messages/:rootId/read": state("markThreadRead", "Move the caller's read position in a thread forward to its root or one of its replies.", "MessageProgressRequest", "MessageProgressResponse", { description: `Members of the room only. It never starts a follow. ${MESSAGES_OFF}` }),
    "POST /api/v1/messages/:rootId/subscription": state("setThreadSubscription", "Follow or mute a thread.", "ThreadSubscriptionRequest", "ThreadSubscriptionResponse", { errors: [401, 403, 404, 409, 413, 422, 503], description: `Members of the room only. \`expectedVersion\` is 0 for the first choice; a stale one is \`409\`. ${MESSAGES_OFF}` }),
    "GET /api/v1/messages/saved": read("listSavedMessages", "The caller's saved messages in rooms they belong to now, latest save first.", "SavedMessageListResponse", { ...PAGE, description: `\`count\` is the number of all of them. ${MESSAGES_OFF}` }),
    "PUT /api/v1/messages/:messageId/save": act("saveMessage", "Save a message for the caller only.", "MessageSaveRequest", "MessageSaveResponse", { description: `Members of the room only; a repeat changes nothing. ${MESSAGES_OFF}` }),
    "DELETE /api/v1/messages/:messageId/save": act("removeMessageSave", "Remove the caller's save of a message.", "MessageSaveRequest", "MessageSaveResponse", { description: `The same answer whether or not a save or a message existed. ${MESSAGES_OFF}` }),
  },
  Handovers: {
    "GET /api/v1/projects/:projectId/handovers": read("listProjectHandovers", "Handovers of a project, newest first.", "HandoverListResponse", { query: "HandoverListQuery", ...PAGE }),
    "POST /api/v1/projects/:projectId/handovers": create("createHandover", "Draft a handover from one team of the project to another.", "CreateHandoverRequest", "HandoverCommandResponse"),
    "GET /api/v1/handovers/:handoverId": read("getHandover", "One handover with its tasks and events.", "HandoverDetailResponse"),
    "PATCH /api/v1/handovers/:handoverId": write("updateHandover", "Change a handover while it is not offered.", "UpdateHandoverRequest", "HandoverCommandResponse"),
    "POST /api/v1/handovers/:handoverId/offer": write("offerHandover", "Offer a handover to the receiving team.", "HandoverTransitionRequest", "HandoverCommandResponse"),
    "POST /api/v1/handovers/:handoverId/request-changes": write("requestHandoverChanges", "Send an offered handover back with a reason.", "RequestHandoverChangesRequest", "HandoverCommandResponse"),
    "POST /api/v1/handovers/:handoverId/acknowledge": write("acknowledgeHandover", "Accept an offered handover.", "HandoverTransitionRequest", "HandoverCommandResponse"),
    "POST /api/v1/handovers/:handoverId/close": write("closeHandover", "Close a handover.", "HandoverTransitionRequest", "HandoverCommandResponse"),
    "POST /api/v1/handovers/:handoverId/cancel": write("cancelHandover", "Cancel a handover.", "CancelHandoverRequest", "HandoverCommandResponse"),
  },
  Coordination: {
    "GET /api/v1/search": read("search", "Projects, tasks, milestones, updates and handovers that match a text.", "SearchResponse", { query: "SearchQuery", variant: { query: "MessageSearchQuery", ok: "MessageSearchResponse" }, ...PAGE, description: "With `type=message`: messages of the rooms the caller belongs to now, newest first, with their own `count`. It takes only `q`, `cursor` and `limit` besides, answers `403` to a token and `404` while the feature is off; `all` never includes it." }),
    "GET /api/v1/team-workspaces": read("listTeamWorkspaces", "Teams whose workspace the caller can open.", "TeamWorkspaceListResponse"),
    "GET /api/v1/team-workspaces/:teamId": read("getTeamWorkspace", "Projects, workload, handovers and updates of a team.", "TeamWorkspaceResponse"),
    "GET /api/v1/calendar": read("getCalendar", "Dated work of at most 93 days.", "CalendarResponse", { query: "CalendarQuery" }),
    "GET /api/v1/weekly-summary": read("getWeeklySummary", "Summary of a week.", "WeeklySummaryResponse", { query: "WeeklySummaryQuery" }),
  },
  Teams: {
    "GET /api/v1/teams": read("listTeams", "Every team.", "TeamListResponse", PAGE),
    "POST /api/v1/teams": create("createTeam", "Create a team.", "CreateTeamRequest", "TeamCommandResponse"),
    "PATCH /api/v1/teams/:teamId": write("renameTeam", "Rename a team.", "RenameTeamRequest", "TeamCommandResponse"),
    "POST /api/v1/teams/:teamId/members": write("addTeamMember", "Add a member to a team.", "AddTeamMemberRequest", "TeamCommandResponse"),
    "DELETE /api/v1/teams/:teamId/members/:userId": write("removeTeamMember", "Remove a member from a team.", "RemoveTeamMemberRequest", "TeamCommandResponse"),
  },
  Members: {
    "GET /api/v1/members": read("listMembers", "Member directory.", "MemberDirectoryResponse", PAGE),
    "GET /api/v1/invitations": read("listInvitations", "Invitations, newest first, without their tokens.", "InvitationListResponse", PAGE),
    "GET /api/v1/members/:userId/owned-projects": read("listMemberOwnedProjects", "Open projects a member owns.", "MemberOwnedProjectsResponse"),
    "PUT /api/v1/members/:userId/role": write("changeMemberRole", "Change the role of a member.", "ChangeMemberRoleRequest", "MemberCommandResponse"),
    "POST /api/v1/members/:userId/suspend": write("suspendMember", "Suspend a member; their next request is refused.", "SuspendMemberRequest", "MemberCommandResponse"),
    "POST /api/v1/members/:userId/reinstate": write("reinstateMember", "Reinstate a suspended member.", "ReinstateMemberRequest", "MemberCommandResponse"),
    "POST /api/v1/members/:userId/remove": write("removeMember", "Remove a member and give their open projects another owner.", "RemoveMemberRequest", "MemberCommandResponse"),
  },
  Files: {
    "POST /api/v1/files": create("createFile", "Upload a private file.", UPLOAD_BODY, UPLOADED, UPLOAD),
    "POST /api/v1/files/:fileId/revisions": create("replaceFile", "Upload a new revision of a file.", UPLOAD_BODY, UPLOADED, UPLOAD),
    "DELETE /api/v1/files/:fileId": write("deleteFile", "Withdraw a file; its revisions stay recorded.", null, exactly({ ok: { const: true } })),
    "GET /files/:fileId": read("downloadFile", "Download the latest revision as an attachment.", FILE),
    "GET /files/:fileId/revisions/:revisionId": read("downloadFileRevision", "Download one revision as an attachment.", FILE),
  },
  "Client journey": {
    "GET /api/v1/projects/:projectId/client": read("getClientJourney", "Draft, current publication and history of the client page.", "ClientJourneyResponse"),
    "PUT /api/v1/projects/:projectId/client/draft": write("saveClientDraft", "Save the draft of the client page.", "SaveClientDraftRequest", "SaveClientDraftResponse"),
    "GET /api/v1/projects/:projectId/client/preview": read("previewClientJourney", "The page the stored draft would publish now.", "ClientPreviewResponse", { errors: [401, 403, 404, 422, 503], description: "`422` while the draft cannot be published." }),
    "GET /api/v1/projects/:projectId/client/deliverable-candidates": read("listDeliverableCandidates", "Evidence files that can become a deliverable.", "DeliverableCandidatesResponse"),
    "POST /api/v1/projects/:projectId/client/publications": create("publishClientJourney", "Publish the draft as a new version.", "PublishClientJourneyRequest", "ClientPublicationCommandResponse"),
    "POST /api/v1/projects/:projectId/client/publications/:publicationId/withdraw": write("withdrawClientPublication", "Withdraw a published version.", "WithdrawClientPublicationRequest", "ClientPublicationCommandResponse"),
    "POST /api/v1/projects/:projectId/client/publications/:publicationId/assets/:assetId/withdraw": write("withdrawClientAsset", "Withdraw one file of a published version.", "WithdrawClientPublicationRequest", "ClientPublicationCommandResponse"),
    "POST /api/v1/projects/:projectId/client/publications/:publicationId/approvals": create("recordExternalApproval", "Record an approval the client gave outside DotTeam.", "RecordExternalApprovalRequest", "ClientPublicationCommandResponse"),
    "PUT /api/v1/projects/:projectId/publication-cadence": write("setPublicationCadence", "Set how often the client page should be published.", "PublicationCadenceRequest", "ProjectCommandResponse"),
  },
  "Share links": {
    "GET /api/v1/projects/:projectId/share-links": read("listShareLinks", "Client links of a project, without their tokens.", "ShareLinkListResponse"),
    "POST /api/v1/projects/:projectId/share-links": create("createShareLink", "Create a client link; only this response has its token.", "CreateShareLinkRequest", "CreateShareLinkResponse", { description: shownOnce(contracts.CLIENT_JOURNEY_REJECTION_REASONS.shareLinkAlreadyCreated) }),
    "POST /api/v1/projects/:projectId/share-links/revocations": write("revokeAllShareLinks", "Revoke every active client link of a project.", "RevokeAllShareLinksRequest", "RevokeAllShareLinksResponse"),
    "POST /api/v1/projects/:projectId/share-links/:linkId/revoke": write("revokeShareLink", "Revoke one client link.", "RevokeShareLinkRequest", "ShareLinkCommandResponse"),
  },
  Jobs: {
    "GET /api/v1/jobs": read("listJobs", "Every scheduled job with its latest run.", "JobListResponse"),
    "POST /api/v1/jobs/:jobName/run": act("runJob", "Run a scheduled job now.", "RunJobRequest", "JobRunResponse"),
  },
  Integrations: {
    "GET /api/v1/integrations/tokens": read("listPersonalAccessTokens", "Personal access tokens, without hash or plaintext.", "PersonalAccessTokenListResponse", { ...PAGE, description: "Owner only." }),
    "POST /api/v1/integrations/tokens": create("createPersonalAccessToken", "Issue a token for an active member; only this response has its plaintext.", "CreatePersonalAccessTokenRequest", "CreatePersonalAccessTokenResponse", { description: `Owner only. ${shownOnce(contracts.INTEGRATION_REJECTION_REASONS.tokenAlreadyCreated)}` }),
    "POST /api/v1/integrations/tokens/:tokenId/revoke": write("revokePersonalAccessToken", "Revoke a token; its next request is refused.", "RevokePersonalAccessTokenRequest", "PersonalAccessTokenCommandResponse", { description: "Owner only." }),
    "GET /api/v1/integrations/github-mappings": read("listGithubMappings", "GitHub repositories mapped to projects the caller can see, without webhook secrets.", "GithubMappingListResponse", { ...PAGE, description: "Owner, Director and CTO only." }),
    "POST /api/v1/integrations/github-mappings": create("createGithubMapping", "Map a repository to a project; the response has the webhook URL and secret.", "CreateGithubMappingRequest", "CreateGithubMappingResponse", { description: "Owner, Director and CTO only. `409` when the repository already has an active mapping." }),
    "POST /api/v1/integrations/github-mappings/:mappingId/revoke": write("revokeGithubMapping", "Refuse later deliveries of a repository; attached evidence stays.", "RevokeGithubMappingRequest", "GithubMappingCommandResponse", { description: "Owner, Director and CTO only." }),
    "POST /api/v1/integrations/github-mappings/:mappingId/reveal-secret": act("revealGithubMappingSecret", "Show the webhook secret again; every reveal is audited.", "RevealGithubMappingSecretRequest", "RevealGithubMappingSecretResponse", { description: "Owner, Director and CTO only. `422` for a revoked mapping." }),
    "POST /api/webhooks/github/:mappingId": {
      id: "receiveGithubWebhook",
      summary: "Receive a GitHub delivery as candidate evidence.",
      description: "Called by GitHub. The signature is the only credential: a session cookie or token is never read.",
      security: [{ githubHmacSignature: [] }],
      errors: [401, 404, 413, 422, 503],
      parameters: ["X-GitHub-Event", "X-GitHub-Delivery"].map((name) => ({ name, in: "header", required: true, schema: { type: "string" } })),
      body: { description: `At most ${contracts.GITHUB_WEBHOOK_BODY_MAX_BYTES} bytes.`, content: json({ type: "object" }) },
      ok: "GithubWebhookResponse",
    },
    "POST /mcp": {
      id: "callMcp",
      summary: "Model Context Protocol endpoint, revision 2026-07-28 only.",
      description: "Stateless JSON-RPC. A tool needs the scope of the matching REST route; its domain errors are tool results with `isError`, not HTTP errors.",
      security: [{ bearerAuth: [] }],
      transports: contracts.PAT_MCP_TRANSPORT_SCOPES,
      errors: [401, 403, 404, 422, 503],
      body: { content: JSON_RPC },
      ok: JSON_RPC,
      responses: {
        202: { description: "Notification accepted; no body." },
        400: { description: "JSON-RPC error: not a request of this protocol revision.", content: JSON_RPC },
        // The protocol library answers it, not the error envelope.
        413: { description: "JSON-RPC error: the body is over 1 MiB.", content: JSON_RPC },
      },
    },
  },
  Modules: {
    "GET /api/v1/modules": read("listModules", "The optional modules that are on.", "ModuleRegistryResponse"),
    "GET /api/v1/settings/modules": read("getModuleSettings", "State and version of every optional module.", "ModuleRegistrySettingsResponse", { description: "Owner only." }),
    "PUT /api/v1/settings/modules/:moduleId": write("switchModule", "Turn an optional module on or off.", "ModuleRegistrySwitchRequest", "ModuleRegistrySwitchResponse", { description: "Owner only; everybody else gets the same `403` for every id. It changes no record of the module. `mutationId` is `null` when the module was in that state already." }),
  },
  Scopes: {
    "GET /api/v1/resource-scopes": read("listResourceScopes", "The projects, teams and company scope the caller reads, by name.", "ResourceScopeListResponse", { query: "ResourceScopeListQuery", description: "A hidden and an absent `teamId` give the same two empty lists." }),
    "GET /api/v1/resource-scopes/people": read("listResourceScopePeople", "Active readers of one scope, by name.", "ResourceScopePeopleResponse", { query: "ResourceScopePeopleQuery", ...PAGE, description: "`teamId` or `projectId` goes with its own `scopeType`." }),
  },
  Documents: {
    "GET /api/v1/documents": read("listDocuments", "The document outline of one scope.", "DocumentOutlineResponse", gated("`teamId` or `projectId` goes with its own `scopeType`.", { query: "DocumentOutlineQuery" })),
    "POST /api/v1/documents": create("createDocument", "Create a document with its first revision.", "DocumentCreateRequest", "DocumentCommandResponse", gated()),
    "GET /api/v1/documents/:documentId": read("getDocument", "One document with its links and the caller's actions.", "DocumentDetailResponse", gated()),
    "PATCH /api/v1/documents/:documentId": write("updateDocument", "Move a document, or change its owner or review date.", "DocumentUpdateRequest", "DocumentCommandResponse", gated()),
    "GET /api/v1/documents/:documentId/versions/:version": read("getDocumentVersion", "One published version of a document.", "DocumentVersionResponse", gated()),
    "GET /api/v1/documents/:documentId/revisions": read("listDocumentRevisions", "Published versions; draft readers also get the other revisions.", "DocumentHistoryResponse", gated("", PAGE)),
    "GET /api/v1/documents/:documentId/revisions/:revision": read("getDocumentRevision", "One revision, for draft readers only.", "DocumentRevisionResponse", gated()),
    "POST /api/v1/documents/:documentId/revisions": write("saveDocument", "Save the text as a new revision.", "DocumentSaveRequest", "DocumentCommandResponse", gated("`409` also when `baseRevision` is not the newest revision.")),
    "POST /api/v1/documents/:documentId/publish": write("publishDocument", "Publish a revision as the next version.", "DocumentPublishRequest", "DocumentCommandResponse", gated()),
    "POST /api/v1/documents/:documentId/restore": write("restoreDocument", "Publish an earlier version again as a new one.", "DocumentRestoreRequest", "DocumentCommandResponse", gated()),
    "POST /api/v1/documents/:documentId/archive": write("archiveDocument", "Archive a document.", "DocumentVersionedRequest", "DocumentCommandResponse", gated()),
    "POST /api/v1/documents/:documentId/unarchive": write("unarchiveDocument", "Bring an archived document back.", "DocumentVersionedRequest", "DocumentUnarchiveResponse", gated()),
    "POST /api/v1/documents/:documentId/tasks": write("linkDocumentTask", "Link a task the caller sees.", "DocumentTaskLinkRequest", "DocumentCommandResponse", gated()),
    "DELETE /api/v1/documents/:documentId/tasks/:taskId": write("unlinkDocumentTask", "Remove the link of a task.", "DocumentVersionedRequest", "DocumentRemovalResponse", gated()),
    "POST /api/v1/documents/:documentId/attachments": write("attachDocumentFile", "Attach a file revision the caller uploaded.", "DocumentAttachRequest", "DocumentCommandResponse", gated()),
    "DELETE /api/v1/documents/:documentId/attachments/:attachmentId": write("detachDocumentFile", "Take an attachment off a document; the file stays.", "DocumentVersionedRequest", "DocumentRemovalResponse", gated()),
  },
  Workflows: {
    "GET /api/v1/workflows": read("listWorkflows", "Workflow templates the caller reads.", "WorkflowListResponse", gated("", { query: "WorkflowListQuery", ...PAGE })),
    "POST /api/v1/workflows": create("createWorkflow", "Create a workflow template with an empty draft.", "WorkflowCreateRequest", "WorkflowCommandResponse", gated()),
    "GET /api/v1/workflows/:workflowId": read("getWorkflow", "One template; the draft for a leader of its scope only.", "WorkflowDetailResponse", gated()),
    "PATCH /api/v1/workflows/:workflowId": write("updateWorkflow", "Change the name, description or draft steps.", "WorkflowUpdateRequest", "WorkflowCommandResponse", gated("`draftSteps` replaces the whole list.")),
    "POST /api/v1/workflows/:workflowId/publish": write("publishWorkflow", "Publish the saved draft as the next version.", "WorkflowPublishRequest", "WorkflowCommandResponse", gated()),
    "POST /api/v1/workflows/:workflowId/archive": write("archiveWorkflow", "Archive a template; its runs go on.", "WorkflowVersionedRequest", "WorkflowCommandResponse", gated()),
    "POST /api/v1/workflows/:workflowId/unarchive": write("unarchiveWorkflow", "Bring an archived template back.", "WorkflowVersionedRequest", "WorkflowCommandResponse", gated()),
    "GET /api/v1/workflows/:workflowId/versions/:version": read("getWorkflowVersion", "The steps of one published version.", "WorkflowVersionResponse", gated()),
  },
  "Workflow runs": {
    "GET /api/v1/workflow-runs": read("listWorkflowRuns", "Workflow runs the caller reads, newest change first.", "WorkflowRunListResponse", gated("", { query: "WorkflowRunListQuery", ...PAGE })),
    "POST /api/v1/workflow-runs": create("startWorkflowRun", "Start a run of a published template version.", "WorkflowRunCreateRequest", "WorkflowRunCommandResponse", gated("`409` also when `workflowVersion` is not the newest version.")),
    "GET /api/v1/workflow-runs/:runId": read("getWorkflowRun", "One run with its steps, proof and the caller's actions.", "WorkflowRunDetailResponse", gated()),
    "PATCH /api/v1/workflow-runs/:runId": write("updateWorkflowRun", "Rename a run or change its owner.", "WorkflowRunUpdateRequest", "WorkflowRunCommandResponse", gated()),
    "GET /api/v1/workflow-runs/:runId/events": read("listWorkflowRunEvents", "History of a run.", "WorkflowRunEventListResponse", gated("", PAGE)),
    "POST /api/v1/workflow-runs/:runId/transitions": write("transitionWorkflowRun", "Pause, resume, cancel or migrate a run.", "WorkflowRunTransitionRequest", "WorkflowRunCommandResponse", gated()),
    "POST /api/v1/workflow-runs/:runId/steps/:stepId/transitions": write("transitionWorkflowRunStep", "Complete, submit, approve, return, fail, retry or skip a step.", "WorkflowRunStepTransitionRequest", "WorkflowRunCommandResponse", gated()),
    "PUT /api/v1/workflow-runs/:runId/steps/:stepId/assignee": write("assignWorkflowRunStep", "Give a step to another person.", "WorkflowRunAssigneeRequest", "WorkflowRunCommandResponse", gated()),
    "PUT /api/v1/workflow-runs/:runId/steps/:stepId/checks": write("checkWorkflowRunStep", "Replace the ticks of the current attempt.", "WorkflowRunChecksRequest", "WorkflowRunCommandResponse", gated()),
    "POST /api/v1/workflow-runs/:runId/steps/:stepId/evidence": write("addWorkflowRunEvidence", "Add a link or file as proof of a step.", "WorkflowRunEvidenceRequest", "WorkflowRunCommandResponse", gated()),
    "POST /api/v1/workflow-runs/:runId/evidence/:evidenceId/withdraw": write("withdrawWorkflowRunEvidence", "Withdraw proof of the current attempt.", "WorkflowRunWithdrawRequest", "WorkflowRunCommandResponse", gated()),
  },
  Clients: {
    "GET /api/v1/clients": read("listClients", "Client records by name.", "ClientRecordListResponse", gated("Owner, Director and CTO only.", { query: "ClientRecordListQuery", ...PAGE })),
    "POST /api/v1/clients": create("createClient", "Create a client record.", "ClientRecordCreateRequest", "ClientRecordCommandResponse", gated("Owner, Director and CTO only.")),
    "GET /api/v1/clients/:clientId": read("getClient", "One client with its contacts and the projects the caller sees.", "ClientRecordDetailResponse", gated("Owner, Director and CTO only.")),
    "PATCH /api/v1/clients/:clientId": write("updateClient", "Change a client record.", "ClientRecordUpdateRequest", "ClientRecordCommandResponse", gated("Owner, Director and CTO only.")),
    "POST /api/v1/clients/:clientId/archive": write("archiveClient", "Archive a client; its project links stay.", "ClientRecordVersionedRequest", "ClientRecordCommandResponse", gated("Owner, Director and CTO only.")),
    "POST /api/v1/clients/:clientId/unarchive": write("unarchiveClient", "Bring an archived client back.", "ClientRecordVersionedRequest", "ClientRecordCommandResponse", gated("Owner, Director and CTO only.")),
    "POST /api/v1/clients/:clientId/contacts": create("addClientContact", "Add a contact to a client.", "ClientContactCreateRequest", "ClientContactCommandResponse", gated("Owner, Director and CTO only.")),
    "PATCH /api/v1/clients/:clientId/contacts/:contactId": write("updateClientContact", "Change a contact.", "ClientContactUpdateRequest", "ClientContactCommandResponse", gated("Owner, Director and CTO only.")),
    "DELETE /api/v1/clients/:clientId/contacts/:contactId": write("removeClientContact", "Remove a contact and empty its personal fields.", "ClientContactRemoveRequest", "ClientContactRemovalResponse", gated("Owner, Director and CTO only.")),
    "GET /api/v1/projects/:projectId/client-record": read("getProjectClient", "The client of a project.", "ClientRecordProjectResponse", gated("Staff get the name only.")),
    "PUT /api/v1/projects/:projectId/client-record": write("setProjectClient", "Link a project to an active client, or to none.", "ClientRecordLinkRequest", "ClientRecordLinkResponse", gated("`expectedVersion` is the version of the project.")),
  },
  Requests: {
    "GET /api/v1/requests": read("listRequests", "Requests and ideas the caller reads.", "IntakeItemListResponse", gated("`clientId` is `403` for Staff.", { query: "IntakeItemListQuery", ...PAGE })),
    "POST /api/v1/requests": create("createRequest", "Capture a request or an idea.", "IntakeItemCreateRequest", "IntakeItemCommandResponse", gated("`clientId` is `403` for Staff.")),
    "GET /api/v1/requests/:requestId": read("getRequest", "One request with its scope changes and the caller's actions.", "IntakeItemDetailResponse", gated()),
    "PATCH /api/v1/requests/:requestId": write("updateRequest", "Change a request that is not decided.", "IntakeItemUpdateRequest", "IntakeItemCommandResponse", gated()),
    "POST /api/v1/requests/:requestId/transitions": write("transitionRequest", "Start triage or reject a request.", "IntakeItemTransitionRequest", "IntakeItemCommandResponse", gated()),
    "POST /api/v1/requests/:requestId/accept": write("acceptRequest", "Accept a request with a new or an existing task.", "IntakeItemAcceptRequest", "IntakeItemCommandResponse", gated()),
    "POST /api/v1/requests/:requestId/scope-changes": write("proposeScopeChange", "Propose a change of the project scope.", "ScopeChangeCreateRequest", "IntakeItemCommandResponse", gated()),
    "POST /api/v1/scope-changes/:scopeChangeId/decision": write("decideScopeChange", "Approve or reject a scope change.", "ScopeChangeDecisionRequest", "IntakeItemCommandResponse", gated()),
  },
  "Saved views": {
    "GET /api/v1/saved-views": read("listSavedViews", "The caller's own views of one list.", "SavedViewListResponse", { query: "SavedViewListQuery", description: "`404` for the list of a module that is off." }),
    "POST /api/v1/saved-views": create("createSavedView", "Save the filters of a list as a view.", "SavedViewCreateRequest", "SavedViewCommandResponse", { description: "`404` for the list of a module that is off." }),
    "PATCH /api/v1/saved-views/:viewId": write("updateSavedView", "Rename a view or replace its filters.", "SavedViewUpdateRequest", "SavedViewCommandResponse", { description: "`404` for the list of a module that is off." }),
    "DELETE /api/v1/saved-views/:viewId": write("deleteSavedView", "Delete a view.", "SavedViewDeleteRequest", "SavedViewRemovalResponse", { description: "`404` for the list of a module that is off." }),
  },
  Exports: {
    "POST /api/v1/exports": state("exportList", "Download the filtered project list as a CSV file.", "ExportCreateRequest", CSV, { description: `Owner, Director and CTO only. At most ${contracts.EXPORT_ROWS_MAX} rows. No \`Idempotency-Key\`: each call is its own audited download.` }),
  },
  Activity: {
    "GET /api/v1/activity": read("listActivity", "Audit events, newest first, with the fields the caller may see.", "ActivityListResponse", { query: "ActivityListQuery", ...PAGE, description: "Owner: every event. Director and CTO: events of projects they can see. Staff: `403`." }),
  },
  Public: {
    "GET /api/health": read("getHealth", "Whether the Worker answers.", exactly({ ok: { const: true }, service: { const: "dotteam" }, runtime: { const: "cloudflare-workers" } }), PUBLIC),
    "GET /p/:token": read("getClientPage", "The published client page of a share link.", HTML, { ...PUBLIC, responses: NEUTRAL_PAGES }),
    "GET /p/:token/assets/:assetId": read("getClientPageAsset", "One published file of a client page.", FILE, { ...PUBLIC, responses: NEUTRAL_PAGES }),
  },
};

const DESCRIPTION = `HTTP API of the DotTeam Worker, generated by \`scripts/generate-openapi.mjs\`; do not edit this file by hand.

Sign-in, sign-out, password reset and invitations under \`/api/auth/*\` are Better Auth's own endpoints and are not described here.

Errors use one envelope, \`ApiErrorBody\`, and every response carries an \`X-Request-Id\` header. The public client pages answer HTML instead.

The body of an \`/api/v1\` command other than a file upload has at most ${contracts.API_BODY_MAX_BYTES} bytes, counted as they arrive; a larger one is \`413\`.

An operation takes a personal access token only when it lists \`bearerAuth\`. \`x-dotteam-pat-scope\` names the scope the token needs (\`any\`: every active token) and \`x-dotteam-pat-transports\` the transports it may have. A scope never gives a right the member does not have.

A dry run (\`${contracts.DRY_RUN_QUERY_PARAM}=${contracts.DRY_RUN_VALUE}\` or \`${contracts.DRY_RUN_HEADER}: ${contracts.DRY_RUN_VALUE}\`) makes every check of the request and writes nothing. Any other value, and either flag on an \`/api/v1\` operation that does not list it, is \`422\`.`;

/** Component name and meaning of each error status; its codes come from `API_ERROR_STATUS`. */
const ERRORS = {
  401: ["Unauthenticated", "No valid session, token or signature."],
  403: ["Forbidden", "The caller may not do this, or a write came from another origin."],
  404: ["NotFound", "Absent, or not visible to the caller; the two are never told apart."],
  409: ["Conflict", "The record changed since it was read, or the `Idempotency-Key` belongs to another request."],
  413: ["PayloadTooLarge", "The body is over the limit."],
  422: ["Unprocessable", "Invalid input (`fieldErrors`), or a change the current state does not allow (`reason`)."],
  429: ["RateLimited", "Too many requests; `Retry-After` says when the next one can succeed."],
  503: ["Unavailable", "Temporarily unavailable. Repeat a write with the same `Idempotency-Key`."],
};

// ---------------------------------------------------------------------------
// Document
// ---------------------------------------------------------------------------

const registry = z.registry();
for (const [name, value] of Object.entries(contracts)) {
  if (name.endsWith("Schema") && value._zod && !registry.has(value)) {
    registry.add(value, { id: name[0].toUpperCase() + name.slice(1, -"Schema".length) });
  }
}

const schemas = {};
/** `$ref` of a contract schema; it and every named schema in it become components. */
function schemaRef(name, io) {
  const schema = contracts[`${name[0].toLowerCase()}${name.slice(1)}Schema`];
  if (!schema) throw new Error(`no contract exports a schema for ${name}`);
  const converted = z.toJSONSchema(schema, {
    io,
    metadata: registry,
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema === contracts.calendarDateSchema) jsonSchema.format = "date";
      // The contract trims before it checks for an empty text, which the conversion does not show.
      if (zodSchema === contracts.messageTextSchema) jsonSchema.pattern = "\\S";
    },
  });
  const { $ref, $defs } = JSON.parse(JSON.stringify(converted).replaceAll('"#/$defs/', '"#/components/schemas/'));
  for (const [id, definition] of Object.entries($defs)) {
    // A schema that reads differently as request and as response needs two names.
    if (schemas[id] && JSON.stringify(schemas[id]) !== JSON.stringify(definition)) {
      throw new Error(`${id} has two different JSON Schemas`);
    }
    schemas[id] = definition;
  }
  return { $ref };
}

const contentOf = (body, io) => (typeof body === "string" ? json(schemaRef(body, io)) : body);

/** The fields of a query schema as parameters; the object itself is not a component. */
function queryParameters({ query, pick, variant }) {
  const id = schemaRef(query, "input").$ref.split("/").at(-1);
  const { properties, required = [] } = schemas[id];
  delete schemas[id];
  for (const { name, schema } of variant ? queryParameters({ query: variant.query }) : []) {
    if ("const" in schema) properties[name] = { ...properties[name], enum: [...properties[name].enum, schema.const] };
  }
  return Object.entries(properties)
    .filter(([name]) => !pick || pick.includes(name))
    .map(([name, schema]) => ({ name, in: "query", ...(required.includes(name) && { required: true }), schema }));
}

const PATH_PARAMETERS = {
  jobName: () => schemaRef("JobName", "input"),
  token: () => ({ type: "string", pattern: contracts.SHARE_LINK_TOKEN_PATTERN.source }),
  assetId: () => ({ type: "string", pattern: contracts.CLIENT_ASSET_ID_PATTERN.source }),
};

function parametersOf(path, entry, dryRun) {
  const shared = [
    ...(entry.page ? ["Cursor", "Limit"] : []),
    ...(dryRun ? ["DryRun", "DryRunHeader"] : []),
    ...(entry.key ? ["IdempotencyKey"] : []),
  ];
  return [
    ...[...path.matchAll(/:(\w+)/g)].map(([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: PATH_PARAMETERS[name]?.() ?? { type: "string" },
    })),
    ...(entry.query ? queryParameters(entry) : []),
    ...(entry.parameters ?? []),
    ...shared.map((name) => ({ $ref: `#/components/parameters/${name}` })),
  ];
}

function successResponses(entry, dryRun) {
  const responses = {};
  for (const status of [entry.status ?? 200].flat()) {
    const content = entry.variant
      ? json({ anyOf: [schemaRef(entry.ok, "output"), schemaRef(entry.variant.ok, "output")] })
      : contentOf(entry.ok, "output");
    responses[status] = { description: status === 201 ? "Created." : "Success.", content };
  }
  if (dryRun) {
    const result = schemaRef("DryRunResponse", "output");
    responses[200] = {
      description: responses[200] ? "Success, or the result of a dry run." : "The result of a dry run.",
      content: json(responses[200] ? { anyOf: [schemaRef(entry.ok, "output"), result] } : result),
    };
  }
  return responses;
}

const usedErrors = new Set();
function errorResponses(entry) {
  const takesInput = entry.key || entry.body || entry.query || entry.page;
  // The shared limit covers a body with a contract and one sent to a command that takes none (`null`); an upload has its own.
  const limited = typeof entry.body === "string" || entry.body === null;
  const statuses = entry.errors ?? [401, 403, 404, ...(entry.key ? [409] : []), ...(limited ? [413] : []), ...(takesInput ? [422] : []), 503];
  return Object.fromEntries(
    statuses.map((status) => {
      usedErrors.add(status);
      return [status, { $ref: `#/components/responses/${ERRORS[status][0]}` }];
    }),
  );
}

function operation(route, tag, entry) {
  const dryRun = contracts.DRY_RUN_ROUTES.includes(route);
  const scope = contracts.patRouteAccess(route);
  const transports = entry.transports ?? (scope && contracts.PAT_REST_TRANSPORT_SCOPES);
  const parameters = parametersOf(route.split(" ")[1], entry, dryRun);
  const body = typeof entry.body === "string" ? { content: contentOf(entry.body, "input") } : entry.body;
  return {
    operationId: entry.id,
    summary: entry.summary,
    ...(entry.description && { description: entry.description }),
    tags: [tag],
    security: entry.security ?? [{ sessionCookie: [] }, ...(scope ? [{ bearerAuth: [] }] : [])],
    ...(scope && { "x-dotteam-pat-scope": scope }),
    ...(transports && { "x-dotteam-pat-transports": transports }),
    ...(parameters.length > 0 && { parameters }),
    ...(body && { requestBody: { required: !entry.optionalBody, ...body } }),
    responses: { ...successResponses(entry, dryRun), ...entry.responses, ...errorResponses(entry) },
  };
}

const paths = {};
for (const [tag, entries] of Object.entries(ROUTES)) {
  for (const [route, entry] of Object.entries(entries)) {
    const [method, path] = route.split(" ");
    const item = (paths[path.replace(/:(\w+)/g, "{$1}")] ??= {});
    item[method.toLowerCase()] = operation(route, tag, entry);
  }
}

const errorBody = schemaRef("ApiErrorBody", "output");
const errors = [...usedErrors].sort().map((status) => {
  const codes = Object.entries(contracts.API_ERROR_STATUS).filter(([, value]) => value === status);
  const [name, description] = ERRORS[status];
  return [
    name,
    {
      description,
      headers: {
        "X-Request-Id": { $ref: "#/components/headers/RequestId" },
        ...(status === 429 && { "Retry-After": { $ref: "#/components/headers/RetryAfter" } }),
      },
      content: json({ allOf: [errorBody, { properties: { error: { enum: codes.map(([code]) => code) } } }] }),
    },
  ];
});

const dryRunFlag = { schema: { const: contracts.DRY_RUN_VALUE } };
const openapi = {
  openapi: "3.1.2",
  info: { title: "DotTeam API", version: "1.0.0", description: DESCRIPTION },
  servers: [{ url: "/" }],
  tags: Object.keys(ROUTES).map((name) => ({ name })),
  paths,
  components: {
    securitySchemes: {
      sessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "__Secure-better-auth.session_token",
        description:
          "Session of an active member (no `__Secure-` prefix on a local http origin). A write also needs an `Origin` header equal to the serving origin.",
      },
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        description:
          "Personal access token (`dtp_…`) of an active member. It never falls back to a session cookie and is never accepted in the URL.",
      },
      githubHmacSignature: {
        type: "apiKey",
        in: "header",
        name: "X-Hub-Signature-256",
        description: "`sha256=` and the hex HMAC-SHA256 of the raw body, keyed with the webhook secret of the mapping.",
      },
    },
    parameters: {
      Cursor: {
        name: "cursor",
        in: "query",
        description: "`nextCursor` of the previous page, with the same filters.",
        schema: { type: "string", minLength: 1, maxLength: contracts.PAGE_CURSOR_MAX_LENGTH },
      },
      Limit: {
        name: "limit",
        in: "query",
        schema: { type: "integer", minimum: 1, maximum: contracts.PAGE_LIMIT_MAX, default: contracts.PAGE_LIMIT_DEFAULT },
      },
      DryRun: { name: contracts.DRY_RUN_QUERY_PARAM, in: "query", description: "Check the request without writing.", ...dryRunFlag },
      DryRunHeader: { name: contracts.DRY_RUN_HEADER, in: "header", description: "The same as the query parameter.", ...dryRunFlag },
      IdempotencyKey: {
        name: "Idempotency-Key",
        in: "header",
        required: true,
        description: "Chosen by the client for one command. A repeated request answers the first result again; another request with the same key is `409`.",
        schema: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$" },
      },
    },
    headers: {
      RequestId: { description: "Id of this request, also in the server log.", schema: { type: "string" } },
      RetryAfter: { description: "Seconds to wait before the next try.", schema: { type: "integer", minimum: 1 } },
    },
    responses: Object.fromEntries(errors),
    schemas: Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => (a < b ? -1 : 1))),
  },
};

const { values, positionals } = parseArgs({ options: { check: { type: "boolean" } }, allowPositionals: true });
const file = positionals[0] ?? fileURLToPath(new URL("../docs/openapi.json", import.meta.url));
const text = `${JSON.stringify(openapi, null, 2)}\n`;
if (!values.check) {
  writeFileSync(file, text);
  console.log(`wrote ${file}`);
} else if (existsSync(file) && readFileSync(file, "utf8") === text) {
  console.log(`${file} is up to date`);
} else {
  console.error(`${file} is out of date; run \`node scripts/generate-openapi.mjs\``);
  process.exitCode = 1;
}
