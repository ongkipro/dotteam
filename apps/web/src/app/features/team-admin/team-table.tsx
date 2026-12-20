import type { OwnerTeamListItem } from "@dotteam/shared/contracts/teams";
import { Ellipsis, Pencil, UserMinus, UserPlus } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { memberCountLabel } from "./team-admin-queries";

export type TeamRowAction = "rename" | "add-member" | "remove-member";

export interface TeamTableProps {
  teams: readonly OwnerTeamListItem[];
  /** `trigger` is the row's actions button; focus returns to it when the dialog closes. */
  onAction: (action: TeamRowAction, team: OwnerTeamListItem, trigger: HTMLElement | null) => void;
}

/** Team list (`ui.team-admin`): name, active member count as text, row actions. */
export function TeamTable({ teams, onAction }: TeamTableProps) {
  return (
    <Table aria-label="Teams">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>Team</TableHead>
          <TableHead>Members</TableHead>
          <TableHead className="w-12">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {teams.map((team) => (
          <TeamRow key={team.id} team={team} onAction={onAction} />
        ))}
      </TableBody>
    </Table>
  );
}

function TeamRow({ team, onAction }: { team: OwnerTeamListItem; onAction: TeamTableProps["onAction"] }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const act = (action: TeamRowAction) => onAction(action, team, triggerRef.current);
  return (
    <TableRow data-team-id={team.id}>
      <TableCell className="font-medium break-words whitespace-normal text-foreground">{team.name}</TableCell>
      <TableCell className="text-text-secondary tabular-nums">{memberCountLabel(team.memberCount)}</TableCell>
      <TableCell className="text-end">
        {/* Not modal: the dialog an item opens is the only modal layer. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Actions for ${team.name}`}
              className="size-11 md:size-8"
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => act("rename")}>
              <Pencil aria-hidden="true" />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => act("add-member")}>
              <UserPlus aria-hidden="true" />
              Add member
            </DropdownMenuItem>
            <DropdownMenuItem className="min-h-11 md:min-h-8" onSelect={() => act("remove-member")}>
              <UserMinus aria-hidden="true" />
              Remove member
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}
