import {
  CONVERSATION_FLAGS,
  type ConversationCapabilitiesResponse,
  type ConversationFlag,
} from "@dotteam/shared/contracts/conversations";

// Feature flags of Messages (TASK-112, `HM-L1-05`): the Worker variable
// `HYBRID_MESSAGES` is a comma list of flag names, fixed when the Worker
// starts. Empty or unset turns everything off.

/** The flags that are on; a name outside `CONVERSATION_FLAGS` turns nothing on. */
export function readConversationFlags(value: string | undefined): ReadonlySet<ConversationFlag> {
  const names = new Set((value ?? "").split(",").map((name) => name.trim()));
  return new Set(CONVERSATION_FLAGS.filter((flag) => names.has(flag)));
}

export function conversationCapabilities(value: string | undefined): ConversationCapabilitiesResponse {
  const flags = readConversationFlags(value);
  return {
    ok: true,
    rooms: flags.has("rooms"),
    dms: false,
    saves: flags.has("saves"),
    taskLinking: flags.has("taskLinking"),
    messageSearch: flags.has("messageSearch"),
  };
}
