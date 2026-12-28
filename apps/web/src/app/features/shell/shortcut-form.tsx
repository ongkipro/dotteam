import { isLeader } from "@dotteam/shared";
import type { RefObject } from "react";
import { NewChannelDialog } from "../messages/new-channel-dialog";
import { CreateProjectDialog } from "../project-directory/create-project-dialog";
import { NewTaskDialog } from "../project-tasks/new-task-dialog";
import type { MeResponse } from "../session/session-query";
import type { ShortcutFormRequest } from "./shortcuts-palette";

/** The canonical form of a create command, over the page the person is on. Loaded when a command asks for it. */
export function ShortcutForm({
  form,
  me,
  returnFocusRef,
  onClose,
}: {
  form: ShortcutFormRequest;
  me: MeResponse;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** `leaves`: another page opens with it. */
  onClose: (leaves: boolean) => void;
}) {
  const shortcut = { returnFocusRef, onClose };
  switch (form.kind) {
    case "channel":
      return <NewChannelDialog teams={form.teams} returnFocusRef={returnFocusRef} onClose={() => onClose(false)} />;
    case "project":
      return <CreateProjectDialog me={me} shortcut={shortcut} />;
    case "task":
      return (
        <NewTaskDialog
          projectId={form.projectId}
          leader={isLeader({ id: me.user.id, role: me.membership.role, capabilities: [] })}
          disabledReason={null}
          onCreated={() => undefined}
          shortcut={shortcut}
        />
      );
  }
}
