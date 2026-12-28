import { ROLE_LABELS } from "@dotteam/shared";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { personName } from "@/components/execution/logic/task-labels";
import { cn } from "@/lib/utils";
import { useChannelTeams } from "../../api/conversations";
import { useMemberDirectory } from "../../api/members";
import { sameNameHints, type Person } from "./message-mentions";

// The people a message can mention (`ui.message-admin`, TASK-193, UI-11): the
// list of the WAI-ARIA combobox pattern. Focus stays in the text field, which
// names the active option; the composer has the keys.

const LIST_MAX_PX = 256;
/** One option stays reachable however little room there is. */
const LIST_MIN_PX = 48;
const GAP_PX = 8;

/**
 * Tells members with the same name apart. The room answer has names only, so
 * the directory and the teams are asked, but only when two names are the same.
 */
export function useSameNameHints(members: readonly Person[]): ReadonlyMap<string, string> {
  const enabled = useMemo(() => sameNameHints(members, () => undefined).size > 0, [members]);
  const directory = useMemberDirectory({ enabled });
  const teams = useChannelTeams(enabled).data;
  const { data, hasNextPage, isFetchingNextPage, isError, fetchNextPage } = directory;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isError) void fetchNextPage();
  }, [enabled, hasNextPage, isFetchingNextPage, isError, fetchNextPage]);
  return useMemo(() => {
    const rows = new Map(data?.pages.flatMap(({ items }) => items).map((row) => [row.id, row]));
    const teamNames = new Map(teams?.map(({ id, name }) => [id, name]));
    return sameNameHints(members, (userId) => {
      const row = rows.get(userId);
      if (row === undefined) return undefined;
      const role = ROLE_LABELS[row.role];
      const names = row.teamIds.flatMap((id) => teamNames.get(id) ?? []);
      return [role.charAt(0).toUpperCase() + role.slice(1), ...names].join(", ");
    });
  }, [members, data, teams]);
}

export function MentionList<P extends Person>({
  id,
  people,
  activeId,
  optionId,
  hints,
  onPoint,
  onPick,
}: {
  id: string;
  people: readonly P[];
  activeId: string;
  optionId: (userId: string) => string;
  hints: ReadonlyMap<string, string>;
  /** The pointer moved over an option, which makes it the active one. */
  onPoint: (userId: string) => void;
  onPick: (person: P) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);

  // Above the field with its label and below the top of the pane, also when a phone's keyboard
  // moves or shrinks what is visible. After every render: the field may have grown.
  useLayoutEffect(() => {
    const list = listRef.current!;
    const visible = window.visualViewport;
    const fit = () => {
      const top = Math.max(list.closest("section")?.getBoundingClientRect().top ?? 0, visible?.offsetTop ?? 0);
      const room = list.getBoundingClientRect().bottom - top - GAP_PX;
      list.style.maxHeight = `${Math.max(LIST_MIN_PX, Math.min(LIST_MAX_PX, room))}px`;
    };
    fit();
    visible?.addEventListener("resize", fit);
    visible?.addEventListener("scroll", fit);
    return () => {
      visible?.removeEventListener("resize", fit);
      visible?.removeEventListener("scroll", fit);
    };
  });
  useLayoutEffect(() => {
    listRef.current!.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <ul
      ref={listRef}
      id={id}
      role="listbox"
      aria-label="People to mention"
      data-slot="mention-list"
      // A press on the list, or on its scroll bar, leaves the focus in the field.
      onMouseDown={(event) => event.preventDefault()}
      className="absolute start-0 bottom-full z-10 mb-1 w-full max-w-sm overflow-y-auto overscroll-contain rounded-md border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
    >
      {people.map((person) => {
        const hint = hints.get(person.id);
        return (
          <li
            key={person.id}
            id={optionId(person.id)}
            role="option"
            aria-selected={person.id === activeId}
            // Not `mouseenter`: a list that opens under a resting pointer keeps its first option.
            onMouseMove={() => onPoint(person.id)}
            onClick={() => onPick(person)}
            className={cn(
              "flex min-h-11 cursor-default flex-col justify-center rounded-sm px-2 py-1.5 [overflow-wrap:anywhere] md:min-h-9",
              person.id === activeId && "bg-soft-indigo ring-1 ring-brand ring-inset",
            )}
          >
            <span>{personName(person.name)}</span>
            {hint === undefined ? null : <span className="text-text-secondary">{hint}</span>}
          </li>
        );
      })}
    </ul>
  );
}
