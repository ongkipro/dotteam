// Shared conversation contract (`shared.conversations`, TASK-110; FR-03,
// DEC-033, DEC-034, DEC-036, DEC-039, `HM-R1`-`HM-R5`): the limits, flags,
// requests and responses of team channels and project discussions, message
// saves, the task audience and message search. Web session only: no personal
// token, CLI, MCP or public access. Direct messages are deferred (TASK-117);
// `dm` is a stored kind only and no request or response here can name one.
// Every read and write answers in the order of `HM-R2`. Used by the Worker
// routes and the web client (docs/spec/07 §Messages API proposal).
import { z } from "zod";
import { pageSchema } from "./common";
import { PROJECT_ID_MAX_LENGTH, projectLifecycleSchema } from "./projects";
import { searchQuerySchema } from "./search";
import { createTaskRequestSchema, TASK_PROJECT_CLOSED_REASON, taskStatusSchema } from "./tasks";

// ---------------------------------------------------------------------------
// Constants, enums and limits
// ---------------------------------------------------------------------------

/** Room kinds a request or response can name. */
export const CONVERSATION_KINDS = ["team", "project"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];
/** Room kinds of the `conversation` table; nobody can read, write or administer a `dm` row (`HM-R1`). */
export const CONVERSATION_STORED_KINDS = [...CONVERSATION_KINDS, "dm"] as const;

/** Names in the comma list of the Worker variable `HYBRID_MESSAGES`; an unset or unknown name turns nothing on. */
export const CONVERSATION_FLAGS = ["rooms", "saves", "taskLinking", "messageSearch"] as const;
export type ConversationFlag = (typeof CONVERSATION_FLAGS)[number];

/**
 * `member`: a room member (`HM-R1`); `oversight`: the `owner` outside the team
 * of a channel, whose reads of messages are recorded (DEC-036). The `owner`
 * sees every project, so a project discussion has no oversight.
 */
export const CONVERSATION_ACCESS = ["member", "oversight"] as const;

/** An actor's explicit choice for one thread; no choice is `null` with version 0. */
export const THREAD_SUBSCRIPTION_CHOICES = ["follow", "mute"] as const;
export type ThreadSubscriptionChoice = (typeof THREAD_SUBSCRIPTION_CHOICES)[number];

/** Notification kinds of messages; one person gets at most one per message and a mention wins (`HM-R4`). */
export const MESSAGE_NOTIFICATION_KINDS = ["message_mentioned", "message_replied"] as const;

/** Upper bound of room, message, team, project and user ids (the guard's identifier limit). */
export const CONVERSATION_ID_MAX_LENGTH = PROJECT_ID_MAX_LENGTH;
/** Team channel name; unique per team by `normalizeName(name)`. */
export const CONVERSATION_NAME_MAX_LENGTH = 120;
/** Upper bound of a message text in Unicode code points, after trim. */
export const MESSAGE_TEXT_MAX_CODE_POINTS = 4000;
/** Upper bound of different mentioned people; duplicate ids are removed before it is checked. */
export const MESSAGE_MENTIONS_MAX = 20;
/** Abuse bound of the sent list with its duplicates; the rule is `MESSAGE_MENTIONS_MAX`. */
const MESSAGE_MENTIONS_SENT_MAX = 1000;
/** Upper bound of a preview, saved or search excerpt in Unicode code points. */
export const MESSAGE_EXCERPT_MAX_CODE_POINTS = 200;
export const MESSAGE_PAGE_LIMIT_DEFAULT = 30;
export const MESSAGE_PAGE_LIMIT_MAX = 50;
/** Upper bound of different ids in each list of the task audience; more is `422`. */
export const TASK_AUDIENCE_IDS_MAX = 250;

export const CONVERSATION_RATE_BUCKETS = ["message_send", "team_room_create"] as const;
export type ConversationRateBucket = (typeof CONVERSATION_RATE_BUCKETS)[number];
/**
 * Fixed-window limits; above them `429 RATE_LIMITED` with a `Retry-After`
 * header. `message_send` counts per actor and room. `team_room_create` counts
 * new team channels per leader over all teams, so its scope is the actor too.
 * A replay and the opening of an existing room count nothing.
 */
export const CONVERSATION_RATE_LIMITS = {
  message_send: { max: 30, windowSeconds: 60 },
  team_room_create: { max: 10, windowSeconds: 3600 },
} as const satisfies Record<ConversationRateBucket, { max: number; windowSeconds: number }>;

/** Longest time a visible room may show old content; the client refreshes over HTTP, without a socket. */
export const MESSAGE_FRESHNESS_SECONDS = 30;
/** Synthetic volume, load and p95 budgets for the measurements of Messages (`HM-L1-04`, docs/spec/12). */
export const MESSAGE_WORKLOAD_ENVELOPE = {
  organizations: 1,
  teams: 10,
  users: 50,
  projects: 100,
  activeProjects: 25,
  concurrentSessions: 20,
  messages: 50_000,
  readP95Ms: 750,
  mutationP95Ms: 1500,
} as const;

/** Shown when a team channel is created and always in its header (DEC-034). */
export const RETAINED_HISTORY_DISCLOSURE =
  "People who join this team later can read all earlier messages in this channel. People who leave the team lose access.";

/** Why a room takes no message and no administration; reads, progress, follow, mute and saves stay open. */
export const CONVERSATION_READ_ONLY_REASONS = {
  /** The team channel is archived. */
  archived: "CONVERSATION_ARCHIVED",
  /** The project is `completed`, `canceled` or archived. */
  projectClosed: TASK_PROJECT_CLOSED_REASON,
} as const;
/** `TRANSITION_REJECTED` refinements of a conversation write (`reason` in the envelope). */
export const CONVERSATION_REJECTION_REASONS = {
  ...CONVERSATION_READ_ONLY_REASONS,
  /** A project discussion cannot be renamed or archived by itself. */
  projectDiscussion: "PROJECT_DISCUSSION",
} as const;

export const CONVERSATION_NAME_TAKEN_MESSAGE = "This team already has a channel with this name.";
export const MESSAGE_TEXT_EMPTY_MESSAGE = "Write a message.";
export const MESSAGE_TEXT_TOO_LONG_MESSAGE = `Use at most ${MESSAGE_TEXT_MAX_CODE_POINTS} characters.`;
export const MESSAGE_MENTIONS_TOO_MANY_MESSAGE = `Mention at most ${MESSAGE_MENTIONS_MAX} people.`;
/** Never says which person. */
export const MESSAGE_MENTION_NOT_ELIGIBLE_MESSAGE = "Mention only people in this conversation.";
export const TASK_SOURCE_PAIR_MESSAGE = "Send the source message and the confirmed audience together.";
export const TASK_AUDIENCE_TOO_LARGE_MESSAGE = `This project or conversation has more than ${TASK_AUDIENCE_IDS_MAX} people, so no task can be created from this message.`;

// ---------------------------------------------------------------------------
// Shared parts
// ---------------------------------------------------------------------------

const identifierSchema = z
  .string()
  .regex(/\S/, "Choose a value.")
  .max(CONVERSATION_ID_MAX_LENGTH, `Use at most ${CONVERSATION_ID_MAX_LENGTH} characters.`);

const versionSchema = z.number().int().min(1);
const countSchema = z.number().int().min(0);

/** Version the client last read; a stale value is `409 VERSION_CONFLICT`. */
const expectedVersionSchema = z
  .number("Send the version you last loaded.")
  .int("Send the version you last loaded.")
  .min(1, "Send the version you last loaded.");

/** UTC instant in the D1 text form `YYYY-MM-DDTHH:MM:SSZ` (DEC-029). */
const utcInstantSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

/** ASCII control characters other than tab, line feed and carriage return, as for comments. */
// eslint-disable-next-line no-control-regex
const NON_TEXT_CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
/** A lone UTF-16 surrogate, which could not be stored and returned verbatim. */
const LONE_SURROGATE_PATTERN = /\p{Cs}/u;
/** A channel name is one line: no control character, tab, line or paragraph break. */
const NOT_ONE_LINE_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const TEXT_MALFORMED_MESSAGE = "Remove characters that are not valid text.";

/**
 * Plain text, trimmed; the trimmed text is stored, returned and counted. The
 * installed Zod measures a string in code points, as SQLite `length()` does.
 * `body_normalized` is `normalizeName()` of it, the function that search
 * applies to its query. NFKC can make that key longer than the text.
 */
export const messageTextSchema = z
  .string(MESSAGE_TEXT_EMPTY_MESSAGE)
  .trim()
  .min(1, MESSAGE_TEXT_EMPTY_MESSAGE)
  .max(MESSAGE_TEXT_MAX_CODE_POINTS, MESSAGE_TEXT_TOO_LONG_MESSAGE)
  .refine((text) => !NON_TEXT_CONTROL_PATTERN.test(text), "Remove control characters other than tabs and line breaks.")
  .refine((text) => !LONE_SURROGATE_PATTERN.test(text), TEXT_MALFORMED_MESSAGE);

const conversationNameSchema = z
  .string("Enter a channel name.")
  .trim()
  .min(1, "Enter a channel name.")
  .max(CONVERSATION_NAME_MAX_LENGTH, `Use at most ${CONVERSATION_NAME_MAX_LENGTH} characters.`)
  .refine((name) => !NOT_ONE_LINE_PATTERN.test(name), "Remove tabs, line breaks and control characters.")
  .refine((name) => !LONE_SURROGATE_PATTERN.test(name), TEXT_MALFORMED_MESSAGE);

const excerptSchema = z.string().max(MESSAGE_EXCERPT_MAX_CODE_POINTS);

/** A person: user id and display name, never the email. */
const personSchema = z.strictObject({ id: z.string().min(1), name: z.string() });
const namedRefSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });

/** The room of a message shown elsewhere; `name` is the channel name or the current project name. */
export const conversationRefSchema = z.strictObject({
  id: z.string().min(1),
  kind: z.enum(CONVERSATION_KINDS),
  name: z.string().min(1),
});
export type ConversationRef = z.infer<typeof conversationRefSchema>;

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/conversations/capabilities`: which features are on. Always
 * `200` for a session; it grants nothing. Every other endpoint of a feature
 * that is off answers the neutral `404`.
 */
export const conversationCapabilitiesResponseSchema = z.strictObject({
  ok: z.literal(true),
  rooms: z.boolean(),
  /** Always `false` while TASK-117 is deferred. */
  dms: z.literal(false),
  saves: z.boolean(),
  taskLinking: z.boolean(),
  messageSearch: z.boolean(),
});
export type ConversationCapabilitiesResponse = z.infer<typeof conversationCapabilitiesResponseSchema>;

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/conversations?teamId` or `?projectId` (`limit` and `cursor` are
 * read by the shared page request). A room has a team or a project, so the two
 * exclude each other. One the actor cannot see gives an empty list.
 */
export const conversationListQuerySchema = z
  .strictObject({ teamId: identifierSchema.optional(), projectId: identifierSchema.optional() })
  .refine(({ teamId, projectId }) => teamId === undefined || projectId === undefined, {
    message: "Use only one of teamId and projectId.",
    path: ["projectId"],
  });
export type ConversationListQuery = z.output<typeof conversationListQuerySchema>;

const roomShape = {
  id: z.string().min(1),
  /** Channel name, or the current name of the project. */
  name: z.string().min(1),
};
/** `readOnlyReason` is `null` while the room is open. */
const teamRoomShape = {
  ...roomShape,
  kind: z.literal("team"),
  team: namedRefSchema,
  access: z.enum(CONVERSATION_ACCESS),
  readOnlyReason: z.literal(CONVERSATION_READ_ONLY_REASONS.archived).nullable(),
};
const projectRoomShape = {
  ...roomShape,
  kind: z.literal("project"),
  project: namedRefSchema,
  access: z.literal("member"),
  readOnlyReason: z.literal(CONVERSATION_READ_ONLY_REASONS.projectClosed).nullable(),
};

const roomListShape = {
  /** Newest top-level message; `null` without one. */
  preview: z.strictObject({ sender: personSchema, excerpt: excerptSchema, createdAt: utcInstantSchema }).nullable(),
  /**
   * What others wrote after the actor's own progress: top-level messages, and
   * replies in threads the actor follows. `null` means no count is available,
   * never zero.
   */
  unread: z.strictObject({ messages: countSchema, replies: countSchema }).nullable(),
};
/** Under oversight there is neither a preview nor a count. */
export const conversationListItemSchema = z.discriminatedUnion("kind", [
  z.discriminatedUnion("access", [
    z.strictObject({ ...teamRoomShape, ...roomListShape, access: z.literal("member") }),
    z.strictObject({ ...teamRoomShape, access: z.literal("oversight"), preview: z.null(), unread: z.null() }),
  ]),
  z.strictObject({ ...projectRoomShape, ...roomListShape }),
]);
export type ConversationListItem = z.infer<typeof conversationListItemSchema>;

/**
 * `GET /api/v1/conversations`: newest top-level message first, then `id`. A
 * room without one, and every room under oversight, sorts by its creation, so
 * the order tells an outsider nothing about activity.
 */
export const conversationListResponseSchema = pageSchema(conversationListItemSchema);
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;

const roomDetailShape = {
  version: versionSchema,
  /** Current room members by name, then id: the only source for mentions. */
  members: z.array(personSchema),
};
/**
 * One room. It holds no message text, so reading it under oversight records
 * nothing. `allowedActions` is what the actor may do in this room now; the
 * server decides again on every write. The `owner` may rename and archive a
 * channel under oversight too.
 */
export const conversationDetailSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      ...teamRoomShape,
      ...roomDetailShape,
      allowedActions: z.strictObject({ post: z.boolean(), rename: z.boolean(), archive: z.boolean() }),
    }),
    z.strictObject({
      ...projectRoomShape,
      ...roomDetailShape,
      allowedActions: z.strictObject({ post: z.boolean(), rename: z.literal(false), archive: z.literal(false) }),
    }),
  ])
  .refine(({ access, allowedActions }) => access === "member" || !allowedActions.post, "Oversight allows no post.")
  .refine(
    ({ readOnlyReason, allowedActions: { post, rename, archive } }) => readOnlyReason === null || !(post || rename || archive),
    "A read-only room allows no action.",
  );
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

/** `GET /api/v1/conversations/:id`. */
export const conversationDetailResponseSchema = z.strictObject({
  ok: z.literal(true),
  conversation: conversationDetailSchema,
});
export type ConversationDetailResponse = z.infer<typeof conversationDetailResponseSchema>;

/** `POST /api/v1/conversations` body (`Idempotency-Key` header): opens the room of this team and name, or of this project. */
export const openConversationRequestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("team"), teamId: identifierSchema, name: conversationNameSchema }),
  z.strictObject({ kind: z.literal("project"), projectId: identifierSchema }),
]);
export type OpenConversationInput = z.input<typeof openConversationRequestSchema>;
export type OpenConversationRequest = z.output<typeof openConversationRequestSchema>;

/** Open: `201` for a new room; `200` with `mutationId` `null` for a room that already existed, also a read-only one. */
export const openConversationResponseSchema = z.strictObject({
  ok: z.literal(true),
  conversation: conversationDetailSchema,
  mutationId: z.string().min(1).nullable(),
});
export type OpenConversationResponse = z.infer<typeof openConversationResponseSchema>;

/** `PATCH /api/v1/conversations/:id` body (`Idempotency-Key` header); team channels only. */
export const renameConversationRequestSchema = z.strictObject({
  name: conversationNameSchema,
  expectedVersion: expectedVersionSchema,
});
export type RenameConversationRequest = z.output<typeof renameConversationRequestSchema>;

/** `POST /api/v1/conversations/:id/archive` body (`Idempotency-Key` header); team channels only. */
export const archiveConversationRequestSchema = z.strictObject({ expectedVersion: expectedVersionSchema });
export type ArchiveConversationRequest = z.output<typeof archiveConversationRequestSchema>;

/** Rename and archive (and their replays): the room now, the version the command committed and its mutation id. */
export const conversationCommandResponseSchema = z.strictObject({
  ok: z.literal(true),
  conversation: conversationDetailSchema,
  version: versionSchema,
  mutationId: z.string().min(1),
});
export type ConversationCommandResponse = z.infer<typeof conversationCommandResponseSchema>;

// ---------------------------------------------------------------------------
// Messages and threads
// ---------------------------------------------------------------------------

const MESSAGE_LIMIT_INVALID_MESSAGE = `Limit must be a whole number from 1 to ${MESSAGE_PAGE_LIMIT_MAX}.`;

/**
 * `GET /api/v1/conversations/:id/messages` query. Without `rootId` it reads
 * the top-level messages, with it the replies of that thread. The window is
 * the newest messages, or the ones before, after or around one message. A
 * `rootId` or window message outside this room or thread is the neutral `404`.
 */
export const messageHistoryQuerySchema = z
  .strictObject({
    rootId: identifierSchema.optional(),
    before: identifierSchema.optional(),
    after: identifierSchema.optional(),
    around: identifierSchema.optional(),
    limit: z
      .string()
      .regex(/^[1-9][0-9]?$/, MESSAGE_LIMIT_INVALID_MESSAGE)
      .transform(Number)
      .pipe(z.number().int().max(MESSAGE_PAGE_LIMIT_MAX, MESSAGE_LIMIT_INVALID_MESSAGE))
      .default(MESSAGE_PAGE_LIMIT_DEFAULT),
  })
  .refine(({ before, after, around }) => [before, after, around].filter((anchor) => anchor !== undefined).length <= 1, {
    message: "Use only one of before, after and around.",
    path: ["around"],
  });
export type MessageHistoryQueryInput = z.input<typeof messageHistoryQuerySchema>;
export type MessageHistoryQuery = z.output<typeof messageHistoryQuerySchema>;

/** A task created from the message that the actor sees now. */
export const messageTaskChipSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  status: taskStatusSchema,
});
export type MessageTaskChip = z.infer<typeof messageTaskChipSchema>;

/** Field allowlist of one message. */
export const messageSchema = z
  .strictObject({
    id: z.string().min(1),
    /** Order within the room; for display and comparison only, no request takes it. */
    sequence: z.number().int().min(1),
    /** The top-level message this one replies to; `null` for a top-level message. */
    rootId: z.string().min(1).nullable(),
    sender: personSchema,
    /** Plain text; display it as text, never as HTML or Markdown. */
    text: z.string().min(1),
    /** Mentioned people ordered by name, then id. */
    mentions: z.array(personSchema),
    createdAt: utcInstantSchema,
    /** Replies to a top-level message; `null` for a reply. */
    replyCount: countSchema.nullable(),
    /** Empty while `taskLinking` is off and under oversight. */
    tasks: z.array(messageTaskChipSchema),
    /** The actor saved it; `false` while `saves` is off and under oversight. */
    saved: z.boolean(),
  })
  .refine(({ rootId, replyCount }) => (rootId === null) === (replyCount !== null), "Only a top-level message has a reply count.");
export type Message = z.infer<typeof messageSchema>;

/** The actor's choice for a thread; `version` counts its changes and is what the next change sends as `expectedVersion`. */
export const threadSubscriptionSchema = z
  .strictObject({ choice: z.enum(THREAD_SUBSCRIPTION_CHOICES).nullable(), version: countSchema })
  .refine(({ choice, version }) => (choice === null) === (version === 0), "Only a missing choice has version 0.");
export type ThreadSubscription = z.infer<typeof threadSubscriptionSchema>;

/** One window of a room or thread, oldest message first. */
export const messageHistoryResponseSchema = z.strictObject({
  ok: z.literal(true),
  items: z.array(messageSchema),
  /** Opaque; send it as `before` for older messages. `null` when there are none. */
  olderCursor: z.string().min(1).nullable(),
  /** Opaque; send it as `after` for newer messages. `null` when the window reaches the newest one. */
  newerCursor: z.string().min(1).nullable(),
  /** Newest message of this room or thread, also outside the window; `null` when there is none. */
  highWater: z.strictObject({ messageId: z.string().min(1), sequence: z.number().int().min(1) }).nullable(),
  /**
   * Only with `rootId`, otherwise `null`. `unreadReplies` counts the replies of
   * other people after the reader's position in this thread, 0 while they do not
   * follow it. `subscription` and `unreadReplies` are `null` only under oversight.
   */
  thread: z
    .strictObject({ root: messageSchema, subscription: threadSubscriptionSchema.nullable(), unreadReplies: countSchema.nullable() })
    .nullable(),
});
export type MessageHistoryResponse = z.infer<typeof messageHistoryResponseSchema>;

/**
 * `POST /api/v1/conversations/:id/messages` body (`Idempotency-Key` header).
 * `rootId` names a top-level message of this room; without it the message is a
 * top-level one. Mentioned people are room members when the message is written.
 */
export const sendMessageRequestSchema = z.strictObject({
  text: messageTextSchema,
  rootId: identifierSchema.optional(),
  mentionUserIds: z
    .array(identifierSchema)
    .max(MESSAGE_MENTIONS_SENT_MAX, MESSAGE_MENTIONS_TOO_MANY_MESSAGE)
    .transform((ids) => [...new Set(ids)])
    .pipe(z.array(z.string()).max(MESSAGE_MENTIONS_MAX, MESSAGE_MENTIONS_TOO_MANY_MESSAGE))
    .default([]),
});
export type SendMessageInput = z.input<typeof sendMessageRequestSchema>;
export type SendMessageRequest = z.output<typeof sendMessageRequestSchema>;

/** Send (and its replay): ids only, never the text. */
export const sendMessageResponseSchema = z.strictObject({
  ok: z.literal(true),
  messageId: z.string().min(1),
  sequence: z.number().int().min(1),
  mutationId: z.string().min(1),
});
export type SendMessageResponse = z.infer<typeof sendMessageResponseSchema>;

/**
 * Body of `POST /api/v1/conversations/:id/read` (a message of the room) and
 * `POST /api/v1/messages/:rootId/read` (the root or a reply of the thread).
 * The two positions are separate and only move forward.
 */
export const messageProgressRequestSchema = z.strictObject({ messageId: identifierSchema });
export type MessageProgressRequest = z.output<typeof messageProgressRequestSchema>;

/**
 * The `sequence` of the position after the request; higher than the named
 * message when another device was further. Naming the root of a thread gives at
 * least the root's own `sequence`, so it is never 0.
 */
export const messageProgressResponseSchema = z.strictObject({
  ok: z.literal(true),
  lastReadSequence: z.number().int().min(1),
});
export type MessageProgressResponse = z.infer<typeof messageProgressResponseSchema>;

/**
 * `POST /api/v1/messages/:rootId/subscription` body. `expectedVersion` is the
 * `version` of the thread read: 0 for the first follow or mute.
 */
export const threadSubscriptionRequestSchema = z.strictObject({
  choice: z.enum(THREAD_SUBSCRIPTION_CHOICES, "Choose follow or mute."),
  expectedVersion: z
    .number("Send the version you last loaded.")
    .int("Send the version you last loaded.")
    .min(0, "Send the version you last loaded."),
});
export type ThreadSubscriptionRequest = z.output<typeof threadSubscriptionRequestSchema>;

export const threadSubscriptionResponseSchema = z.strictObject({
  ok: z.literal(true),
  subscription: threadSubscriptionSchema,
});
export type ThreadSubscriptionResponse = z.infer<typeof threadSubscriptionResponseSchema>;

// ---------------------------------------------------------------------------
// Saves
// ---------------------------------------------------------------------------

/** `PUT` and `DELETE /api/v1/messages/:id/save` take no fields: an empty body or `{}`. */
export const messageSaveRequestSchema = z.strictObject({});

/** The state asked for; removing a save answers the same whether or not a save or message existed. */
export const messageSaveResponseSchema = z.strictObject({ ok: z.literal(true), saved: z.boolean() });
export type MessageSaveResponse = z.infer<typeof messageSaveResponseSchema>;

/** A message shown outside its room, for the link and a short excerpt. */
const messageExcerptShape = {
  messageId: z.string().min(1),
  /** The thread to open; `null` for a top-level message. */
  rootId: z.string().min(1).nullable(),
  conversation: conversationRefSchema,
  sender: personSchema,
  excerpt: excerptSchema,
  createdAt: utcInstantSchema,
};

export const savedMessageSchema = z.strictObject({ ...messageExcerptShape, savedAt: utcInstantSchema });
export type SavedMessage = z.infer<typeof savedMessageSchema>;

/** `GET /api/v1/messages/saved`: latest save first. Items and `count` hold only messages of rooms the actor belongs to now. */
export const savedMessageListResponseSchema = z.strictObject({
  ...pageSchema(savedMessageSchema).shape,
  count: countSchema,
});
export type SavedMessageListResponse = z.infer<typeof savedMessageListResponseSchema>;

// ---------------------------------------------------------------------------
// Tasks from messages
// ---------------------------------------------------------------------------

/** Lowercase hex SHA-256 of `taskAudienceCanonicalString()` in UTF-8; opaque to the client. */
const audienceRevisionSchema = z.string().regex(/^[0-9a-f]{64}$/, "Confirm the audience again.");

/** `GET /api/v1/projects/:projectId/task-audience?sourceMessageId` query. */
export const taskAudienceQuerySchema = z.strictObject({ sourceMessageId: identifierSchema });
export type TaskAudienceQuery = z.output<typeof taskAudienceQuerySchema>;

/** Who will see the task and who sees its source, as counts: never a member list. */
export const taskAudienceResponseSchema = z.strictObject({
  ok: z.literal(true),
  project: namedRefSchema,
  projectViewerCount: countSchema,
  source: conversationRefSchema,
  sourceMemberCount: countSchema,
  audienceRevision: audienceRevisionSchema,
});
export type TaskAudienceResponse = z.infer<typeof taskAudienceResponseSchema>;

/** An id in the canonical string, which separates its parts with `|` and `,`. */
const audienceIdSchema = identifierSchema.regex(/^[^|,]+$/);
/** Different ids in UTF-16 code unit order, the same in every locale; duplicates do not count for the limit. */
const audienceIdsSchema = z
  .array(audienceIdSchema)
  .transform((ids) => [...new Set(ids)].sort())
  .pipe(z.array(z.string()).max(TASK_AUDIENCE_IDS_MAX, TASK_AUDIENCE_TOO_LARGE_MESSAGE));

/** One live snapshot of what an audience revision covers. Server only: no response carries it. */
export const taskAudienceSnapshotSchema = z.strictObject({
  projectId: audienceIdSchema,
  ownerUserId: audienceIdSchema,
  lifecycle: projectLifecycleSchema,
  archivedAt: utcInstantSchema.nullable(),
  sourceRoomId: audienceIdSchema,
  /** Active users who see the destination project now. */
  projectViewerIds: audienceIdsSchema,
  /** Room members of the source room (`HM-R1`). */
  sourceMemberIds: audienceIdsSchema,
});
export type TaskAudienceSnapshot = z.infer<typeof taskAudienceSnapshotSchema>;

/**
 * The text whose SHA-256 is the `audienceRevision` (`HM-L1-03`). The order in
 * which ids were read does not matter. It names no actor: the same project and
 * room give every reader the same revision. Throws the `ZodError` of an invalid
 * snapshot; a service that answers `422` for a large audience parses it first.
 */
export function taskAudienceCanonicalString(input: TaskAudienceSnapshot): string {
  const snapshot = taskAudienceSnapshotSchema.parse(input);
  return [
    "v1",
    snapshot.projectId,
    snapshot.ownerUserId,
    snapshot.lifecycle,
    snapshot.archivedAt ?? "",
    snapshot.sourceRoomId,
    snapshot.projectViewerIds.join(","),
    snapshot.sourceMemberIds.join(","),
  ].join("|");
}

/**
 * `POST /api/v1/projects/:projectId/tasks` body from a web session: the
 * existing request plus an optional source, both fields or neither. Without a
 * source the parsed value equals that of `createTaskRequestSchema`. Tokens,
 * CLI and MCP keep that schema, which refuses both fields.
 */
export const createTaskFromMessageRequestSchema = createTaskRequestSchema
  .safeExtend({
    sourceMessageId: identifierSchema.optional(),
    audienceRevision: audienceRevisionSchema.optional(),
  })
  .refine((value) => value.sourceMessageId === undefined || value.audienceRevision !== undefined, {
    path: ["audienceRevision"],
    message: TASK_SOURCE_PAIR_MESSAGE,
  })
  .refine((value) => value.audienceRevision === undefined || value.sourceMessageId !== undefined, {
    path: ["sourceMessageId"],
    message: TASK_SOURCE_PAIR_MESSAGE,
  });
export type CreateTaskFromMessageInput = z.input<typeof createTaskFromMessageRequestSchema>;
export type CreateTaskFromMessageRequest = z.output<typeof createTaskFromMessageRequestSchema>;

/**
 * `GET /api/v1/tasks/:taskId/source`: the message a visible task came from, as
 * a link without its text. `null` for a task without a source and for a
 * source outside the actor's rooms alike.
 */
export const taskSourceResponseSchema = z.strictObject({
  ok: z.literal(true),
  source: z
    .strictObject({
      messageId: messageExcerptShape.messageId,
      rootId: messageExcerptShape.rootId,
      conversation: conversationRefSchema,
    })
    .nullable(),
});
export type TaskSourceResponse = z.infer<typeof taskSourceResponseSchema>;

// ---------------------------------------------------------------------------
// Message search
// ---------------------------------------------------------------------------

/**
 * `GET /api/v1/search?type=message` (`limit` and `cursor` are read by the
 * shared page request). `q` has the rules of the present search. `message` is
 * no member of `SEARCH_TYPES`: `all`, its kinds and their counts stay as they are.
 */
export const messageSearchQuerySchema = z.strictObject({
  type: z.literal("message"),
  q: searchQuerySchema.shape.q,
});
export type MessageSearchQuery = z.output<typeof messageSearchQuerySchema>;

export const messageSearchItemSchema = z.strictObject({ kind: z.literal("message"), ...messageExcerptShape });
export type MessageSearchItem = z.infer<typeof messageSearchItemSchema>;

/** Newest message first. Items and `count` hold only messages of rooms the actor belongs to now, archived rooms too. */
export const messageSearchResponseSchema = z.strictObject({
  ...pageSchema(messageSearchItemSchema).shape,
  count: countSchema,
});
export type MessageSearchResponse = z.infer<typeof messageSearchResponseSchema>;
