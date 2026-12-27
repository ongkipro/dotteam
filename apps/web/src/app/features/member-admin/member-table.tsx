import { formatRoleLabel } from "../../lib/format";
import type { OwnerMemberDirectoryItem } from "@dotteam/shared/contracts/members";
import { Ellipsis, KeyRound, RotateCcw, ShieldCheck, UserMinus, UserX, Users } from "lucide-react";
import { Fragment, useRef, type ComponentType } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MEMBER_STATUS_TEXT, memberDisplayName, teamNamesOf } from "./member-admin-queries";

export type MemberRowAction =
  | "change-role"
  | "edit-teams"
  | "issue-recovery"
  | "suspend"
  | "reinstate"
  | "remove";

interface ActionItem {
  action: MemberRowAction;
  label: string;
  icon: ComponentType<{ "aria-hidden"?: boolean | "true" }>;
}

const ACTIVE_ACTIONS: readonly (readonly ActionItem[])[] = [
  [
    { action: "change-role", label: "Change role", icon: ShieldCheck },
    { action: "edit-teams", label: "Edit teams", icon: Users },
    { action: "issue-recovery", label: "Issue recovery link", icon: KeyRound },
  ],
  [
    { action: "suspend", label: "Suspend", icon: UserX },
    { action: "remove", label: "Remove", icon: UserMinus },
  ],
];

const SUSPENDED_ACTIONS: readonly (readonly ActionItem[])[] = [
  [{ action: "reinstate", label: "Reinstate", icon: RotateCcw }],
  [{ action: "remove", label: "Remove", icon: UserMinus }],
];

/**
 * Actions the TASK-051 and TASK-008 APIs accept for a row: none for the
 * `owner` (never a target) or a removed member (terminal); role, teams,
 * recovery, suspension and removal for an active member; reinstatement and
 * removal for a suspended one.
 */
export function memberRowActions(member: OwnerMemberDirectoryItem): readonly (readonly ActionItem[])[] {
  if (member.role === "owner" || member.status === "removed") return [];
  return member.status === "active" ? ACTIVE_ACTIONS : SUSPENDED_ACTIONS;
}

export interface MemberTableProps {
  members: readonly OwnerMemberDirectoryItem[];
  teamNames: ReadonlyMap<string, string>;
  /** `trigger` is the row's actions button; focus returns to it when the dialog closes. */
  onAction: (action: MemberRowAction, member: OwnerMemberDirectoryItem, trigger: HTMLElement | null) => void;
}

/**
 * Member list (`ui.member-admin`): name with email, role, status and teams as
 * plain text, row actions. Below 768 px role, status and teams fold into the
 * member cell, so the table never scrolls sideways on a phone.
 */
export function MemberTable({ members, teamNames, onAction }: MemberTableProps) {
  return (
    <Table aria-label="Members">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Member</TableHead>
          <TableHead className="hidden md:table-cell">Role</TableHead>
          <TableHead className="hidden md:table-cell">Status</TableHead>
          <TableHead className="hidden md:table-cell">Teams</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map((member) => (
          <MemberRow key={member.id} member={member} teamNames={teamNames} onAction={onAction} />
        ))}
      </TableBody>
    </Table>
  );
}

function MemberRow({
  member,
  teamNames,
  onAction,
}: {
  member: OwnerMemberDirectoryItem;
  teamNames: ReadonlyMap<string, string>;
  onAction: MemberTableProps["onAction"];
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const name = memberDisplayName(member);
  const teams = teamNamesOf(member.teamIds, teamNames);
  const teamsText = teams.length === 0 ? "No team" : teams.join(", ");
  const groups = memberRowActions(member);
  return (
    <TableRow data-member-id={member.id}>
      <TableCell className="whitespace-normal">
        <div className="grid gap-0.5">
          <span className="font-medium break-words text-foreground">{name}</span>
          <span className="break-all text-text-secondary">{member.email}</span>
          <span className="text-text-secondary md:hidden">
            {formatRoleLabel(member.role)} · {MEMBER_STATUS_TEXT[member.status]} · {teamsText}
          </span>
        </div>
      </TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{formatRoleLabel(member.role)}</TableCell>
      <TableCell className="hidden text-foreground md:table-cell">{MEMBER_STATUS_TEXT[member.status]}</TableCell>
      <TableCell className="hidden break-words whitespace-normal text-text-secondary md:table-cell">
        {teamsText}
      </TableCell>
      <TableCell className="text-end">
        {groups.length === 0 ? null : (
          // Not modal: the dialog an item opens is the only modal layer.
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                ref={triggerRef}
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Actions for ${name}`}
                className="size-11 md:size-8"
              >
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              {groups.map((group, index) => (
                <Fragment key={group[0]?.action ?? index}>
                  {index > 0 ? <DropdownMenuSeparator /> : null}
                  {group.map(({ action, label, icon: Icon }) => (
                    <DropdownMenuItem
                      key={action}
                      className="min-h-11 md:min-h-8"
                      onSelect={() => onAction(action, member, triggerRef.current)}
                    >
                      <Icon aria-hidden="true" />
                      {label}
                    </DropdownMenuItem>
                  ))}
                </Fragment>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </TableCell>
    </TableRow>
  );
}
