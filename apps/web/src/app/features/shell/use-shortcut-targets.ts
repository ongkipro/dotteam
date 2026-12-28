import type { ConversationListItem } from "@dotteam/shared/contracts/conversations";
import { projectListResponseSchema, type ProjectListItem } from "@dotteam/shared/contracts/projects";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiRequest } from "../../api/client";
import {
  isDenial,
  readAllPages,
  useChannelTeams,
  useConversationCapabilities,
  useRoomList,
  type ChannelTeam,
} from "../../api/conversations";
import { projectQueryKeys } from "../../api/projects";
import type { MeResponse } from "../session/session-query";
import { neverRead, readFailed, useFeaturesPending, useOwnRead, type AttentionRead } from "../workspace-overview/attention-state";
import { changeShortcuts, withOnly } from "./shortcut-store";

// What the palette may name (`ui.shortcuts`, TASK-120): the rooms and projects
// the person can open now, read when the palette opens and again while it is
// open. Nothing held from before shows, since access may have ended.

/** As often as the room list. */
const PROJECTS_REFRESH_MS = 25_000;

function useOpenProjects(actorId: string) {
  return useQuery({
    // Below the lists, so a new project or a changed one asks again. Not the
    // directory's own list, which may hold only its first page.
    queryKey: [...projectQueryKeys.lists(), "shortcuts", actorId],
    queryFn: async ({ signal }): Promise<ProjectListItem[] | null> => {
      try {
        return await readAllPages((page) =>
          apiRequest(`/api/v1/projects?archived=include&${page}`, { schema: projectListResponseSchema, signal }),
        );
      } catch (error) {
        if (isDenial(error)) return null;
        throw error;
      }
    },
    gcTime: 0,
    refetchInterval: ({ state }) => (state.data === null ? false : PROJECTS_REFRESH_MS),
    refetchOnWindowFocus: ({ state }) => state.data !== null,
    refetchOnReconnect: ({ state }) => state.data !== null,
  });
}

export interface TargetRead<Item> {
  /** `undefined` before the first answer since the palette opened. */
  items: readonly Item[] | undefined;
  /** The last read failed or could not start; `items`, if any, are older. */
  failed: boolean;
}

function targetRead<Item>(read: AttentionRead, items: readonly Item[] | undefined): TargetRead<Item> {
  return { items, failed: readFailed(read) || neverRead(read) };
}

export function useShortcutTargets(me: MeResponse) {
  const actorId = me.user.id;
  const { role } = me.membership;
  const queryClient = useQueryClient();
  const capabilities = useConversationCapabilities();
  const features = capabilities.isError ? undefined : capabilities.data;
  const featuresPending = useFeaturesPending();
  const roomsOn = features?.rooms === true;

  const list = useRoomList(roomsOn);
  const ownList = useOwnRead(list);
  const reading = roomsOn ? ownList.data : undefined;
  // `404` for the list means that rooms were turned off meanwhile.
  const hasRooms = roomsOn && reading?.state !== "denied";
  const rooms: TargetRead<ConversationListItem> | null = hasRooms ? targetRead(ownList, reading?.rooms) : null;

  const projectsQuery = useOpenProjects(actorId);
  const projects = targetRead(projectsQuery, projectsQuery.data === null ? [] : projectsQuery.data);

  // The server's rule: the owner for every team, a Director or CTO for their own. Staff ask for nothing.
  const teamsQuery = useChannelTeams(hasRooms && role !== "staff");
  const teams = useOwnRead(teamsQuery);
  const teamsFailed = hasRooms && role !== "staff" && (readFailed(teams) || neverRead(teams));
  const channelTeams: readonly ChannelTeam[] =
    hasRooms && role !== "staff" && !teams.isError ? (teams.data?.filter(({ isMember }) => role === "owner" || isMember) ?? []) : [];

  useEffect(() => {
    if (reading === undefined) return;
    const memberOf = reading.state === "open" ? reading.rooms.filter(({ access }) => access === "member") : [];
    changeShortcuts(queryClient, actorId, (held) => withOnly(held, "room", new Set(memberOf.map(({ id }) => id))));
  }, [queryClient, actorId, reading]);
  const openProjects = projectsQuery.data;
  useEffect(() => {
    if (openProjects === undefined) return;
    changeShortcuts(queryClient, actorId, (held) => withOnly(held, "project", new Set(openProjects?.map(({ id }) => id))));
  }, [queryClient, actorId, openProjects]);

  return {
    /** It is still open whether there are rooms. */
    featuresPending,
    /**
     * Nobody could say which Messages features are on. None shows then and none
     * is reported as failed (`HM-R5`), but "nothing found" would be too much.
     */
    featuresUnknown: features === undefined && !featuresPending,
    /** `null` while rooms are off. */
    rooms,
    projects,
    channelTeams,
    teamsFailed,
    savesOn: hasRooms && features?.saves === true,
    messageSearchOn: features?.messageSearch === true,
    retry: () => {
      if (rooms?.failed) void list.refetch();
      if (teamsFailed) void teamsQuery.refetch();
      if (projects.failed) void projectsQuery.refetch();
    },
  };
}
