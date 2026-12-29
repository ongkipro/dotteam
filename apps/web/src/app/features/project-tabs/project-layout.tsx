import type { ProjectLifecycle } from "@dotteam/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { Check, ChevronDown, ChevronLeft } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ApiError } from "../../api/client";
import { openRoomAnew, useProjectDiscussion } from "../../api/conversations";
import { useProject } from "../../api/projects";
import { PROJECT_RETURN_TABS } from "../messages/messages-search";
import { opensElsewhere } from "../messages/return-link";
import { isProjectMoreSegment, projectMoreItemsFor } from "../shell/project-more-tabs";
import { useShellNotFound } from "../shell/shell-not-found";
import { useShellFeatures } from "../shell/use-shell-features";
import { useShellMe } from "../shell/use-shell-me";
import { useMessagesFeature } from "../workspace-overview/attention-state";
import { StartDiscussionDialog } from "./start-discussion-dialog";

// Project layout (`ui.project-tabs`, TASK-055, TASK-077, TASK-099) around
// every `/app/projects/$projectId/*` page: the way back to Projects and the
// text tabs Overview, Tasks, Updates, Timeline and Handovers (B02-L2-21,
// B03-L2-14), plus Client for a leader the project's
// `allowedActions.clientJourney.view` admits (B04-L2-12), above the routed
// tab page, which owns the page's `<main>`. Below 768 px the tabs are wider
// than the screen, so the tab strip scrolls sideways on its own (each tab
// stays a 44 px target) and the page never does; a 24 px edge fade marks
// the side that has more tabs. The layout reads the same project
// detail query as the overview (one cached request). A `404` from it — on
// the first load or on a background refetch over cached data — replaces the
// whole subtree with the neutral not-found: no tabs, no project data, no id.
// Tabs appear only once the project has loaded, so they never render for a
// hidden project.
// TASK-190: while Messages is on, Discussion after Overview leads to the
// project's room in Messages and back to the tab it was opened from. Before
// there is a room, whoever may administer rooms gets Start discussion in its
// place while the project is open; everyone else gets nothing.
// TASK-202: the last item, More, holds the pages of the optional modules.

/**
 * `data-route-id` of the project overview and of the project not-found: the
 * project route itself (the URL `/app/projects/$projectId`), kept from
 * TASK-046 so the deep link keeps its test hook.
 */
export const PROJECT_ROUTE_ID = "/app/projects/$projectId";

/**
 * The project tabs in order. `segment` is the path segment right after the
 * project id that the tab's pages share (`""` for Overview), so every page
 * under a tab (`…/client/sharing`) belongs to it.
 */
const PROJECT_TABS = [
  { label: "Overview", to: "/app/projects/$projectId", segment: "", exact: true },
  { label: "Tasks", to: "/app/projects/$projectId/tasks", segment: "tasks", exact: false },
  { label: "Updates", to: "/app/projects/$projectId/updates", segment: "updates", exact: false },
  { label: "Timeline", to: "/app/projects/$projectId/timeline", segment: "timeline", exact: false },
  { label: "Handovers", to: "/app/projects/$projectId/handovers", segment: "handovers", exact: false },
  { label: "Client", to: "/app/projects/$projectId/client", segment: "client", exact: false },
] as const;

type ProjectTab = (typeof PROJECT_TABS)[number];

/** The tabs a reader gets: `Client` only when the project admits them to the client journey (B04-L2-12). */
export function visibleProjectTabs(clientJourneyView: boolean): readonly ProjectTab[] {
  return PROJECT_TABS.filter((tab) => tab.segment !== "client" || clientJourneyView);
}

/**
 * The tab segment of a project path: the segment right after the project id
 * (`/app/projects/<id>/client/sharing` → `client`), `""` on the overview.
 */
export function projectTabSegment(pathname: string): string {
  return pathname.split("/").filter((part) => part !== "")[3] ?? "";
}

/** Width of the strip's edge fade, which a revealed tab keeps clear of. */
const EDGE_FADE_PX = 24;

/** The edge fade of a scrolled strip, by which sides hide more tabs (below 768 px only). */
const EDGE_FADE_CLASS = {
  none: "",
  start: "max-md:[mask-image:linear-gradient(to_right,transparent,black_24px)]",
  end: "max-md:[mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]",
  both: "max-md:[mask-image:linear-gradient(to_right,transparent,black_24px,black_calc(100%-24px),transparent)]",
} as const;

type StripEdges = keyof typeof EDGE_FADE_CLASS;

/**
 * Text tab: current label in text color over a 2 px indigo underline; no
 * pill, no icon. The underline sits inside the tab's box and covers the
 * row's hairline. Below 768 px, where the strip scrolls and would clip
 * anything outside a tab, the focus ring is inset (as on the mobile tab bar).
 */
const TAB_LINK_CLASS =
  "relative flex h-11 min-w-11 items-center justify-center rounded-md px-1 whitespace-nowrap text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:focus-visible:ring-inset md:h-10 data-[status=active]:font-medium data-[status=active]:text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand after:opacity-0 data-[status=active]:after:opacity-100";

/** Whether a project detail query failed with the neutral `404` (hidden or absent id). */
export function isProjectNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

/** The way back to the directory; never marked current (it is not the page shown). */
function BackToProjects() {
  return (
    <Link
      to="/app/projects"
      activeOptions={{ exact: true }}
      activeProps={{}}
      className="-ms-1 inline-flex min-h-11 items-center gap-1 self-start rounded-md px-1 text-text-secondary outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-8"
    >
      <ChevronLeft aria-hidden="true" className="size-4" />
      Projects
    </Link>
  );
}

/**
 * Scrolls a sideways-scrolling tab strip (< 768 px) just enough to show `tab`
 * whole and clear of the edge fade; the page itself never scrolls for it.
 */
function revealTabInStrip(list: HTMLUListElement, tab: HTMLElement): void {
  if (list.scrollWidth <= list.clientWidth) return;
  // The list is the tab's offset parent (`relative`), so this is its place in the strip.
  const start = tab.offsetLeft;
  const end = start + tab.offsetWidth;
  if (start < list.scrollLeft + EDGE_FADE_PX) {
    list.scrollLeft = start - EDGE_FADE_PX;
  } else if (end > list.scrollLeft + list.clientWidth - EDGE_FADE_PX) {
    list.scrollLeft = end - list.clientWidth + EDGE_FADE_PX;
  }
}

/** Which sides of the strip hide more tabs now. */
function stripEdgesOf(list: HTMLUListElement): StripEdges {
  const start = list.scrollLeft > 1;
  const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
  if (start && end) return "both";
  if (start) return "start";
  return end ? "end" : "none";
}

/**
 * Keeps the current tab in the strip's view after each navigation and each
 * width change (a rotated phone, a narrowed window), and tracks which edges
 * fade.
 */
function useCurrentTabInView(tabs: readonly ProjectTab[]) {
  const listRef = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState<StripEdges>("none");
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // The tab of the segment after the project id, else Overview: read from
  // the path, not from the links' active state, which can settle a render
  // after the list mounts.
  const segment = projectTabSegment(pathname);
  const currentTab = isProjectMoreSegment(segment) ? "more" : (tabs.find((tab) => tab.segment === segment)?.segment ?? "");
  const updateEdges = useCallback(() => {
    if (listRef.current) setEdges(stripEdgesOf(listRef.current));
  }, []);
  const revealCurrentTab = useCallback(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>(`[data-project-tab="${currentTab}"]`);
    if (list && current) revealTabInStrip(list, current);
    updateEdges();
  }, [currentTab, updateEdges]);
  useLayoutEffect(() => {
    revealCurrentTab();
  }, [revealCurrentTab, tabs.length]);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(revealCurrentTab);
    observer.observe(list);
    return () => observer.disconnect();
  }, [revealCurrentTab]);
  return { listRef, edges, updateEdges, revealCurrentTab };
}

/** The project lifecycles with an open discussion; in the others nobody may start one. */
const OPEN_LIFECYCLES: readonly ProjectLifecycle[] = ["draft", "active", "on_hold"];

/** The way into the project discussion, or its start; `null` without either. It is no page of the project, so it is never current. */
function DiscussionTab({
  projectId,
  projectName,
  open,
  onShown,
}: {
  projectId: string;
  projectName: string;
  open: boolean;
  onShown: () => void;
}) {
  const queryClient = useQueryClient();
  const roomsOn = useMessagesFeature("rooms");
  const discussion = useProjectDiscussion(projectId, roomsOn);
  const mayStart = useShellMe().membership.role !== "staff" && open;
  const { segment, returned } = useRouterState({
    select: ({ location }) => ({
      segment: projectTabSegment(location.pathname),
      returned: location.state.fromDiscussion === true,
    }),
    structuralSharing: true,
  });
  const linkRef = useRef<HTMLAnchorElement>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const roomId = roomsOn && !discussion.isError ? discussion.data : undefined;
  const linked = typeof roomId === "string";
  useEffect(() => {
    if (returned && linked && document.activeElement === document.body) linkRef.current?.focus({ preventScroll: true });
  }, [returned, linked]);
  const hidden = roomId === undefined || (roomId === null && !mayStart);
  useLayoutEffect(() => {
    if (!hidden) onShown();
  }, [hidden, linked, onShown]);
  // The dialog stays until its own navigation, also when the room exists meanwhile.
  const dialog = starting ? (
    <StartDiscussionDialog
      projectId={projectId}
      projectName={projectName}
      from={returnTabOf(segment)}
      returnFocusTo={() =>
        startRef.current ?? linkRef.current ?? document.querySelector<HTMLElement>("[data-slot=project-tabs] [aria-current=page]")
      }
      onClose={() => setStarting(false)}
    />
  ) : null;
  return (
    <>
      {hidden ? null : (
        <li>
          {roomId === null ? (
            <button ref={startRef} type="button" className={TAB_LINK_CLASS} onClick={() => setStarting(true)}>
              Start discussion
            </button>
          ) : (
            <Link
              ref={linkRef}
              to="/app/messages/$conversationId"
              params={{ conversationId: roomId }}
              search={{ from: returnTabOf(segment) }}
              onClick={(event) => {
                // The room may be held as denied from before; who sees the project is a member now.
                if (!opensElsewhere(event)) openRoomAnew(queryClient, roomId, "member");
              }}
              className={TAB_LINK_CLASS}
            >
              Discussion
            </Link>
          )}
        </li>
      )}
      {/* At the same place in both cases, so it keeps its state and its key. */}
      {dialog}
    </>
  );
}

function returnTabOf(segment: string) {
  return (segment in PROJECT_RETURN_TABS ? PROJECT_RETURN_TABS[segment as keyof typeof PROJECT_RETURN_TABS] : PROJECT_RETURN_TABS[""]).from;
}

/** The open page has a check and heavier text; the highlight of the focused item is a background only. */
const MORE_ITEM_CLASS = "min-h-11 md:min-h-8 aria-[current=page]:font-medium";

/**
 * "More" (TASK-202): Workflow and Requests of this project, and Documents, which
 * opens Knowledge with the project chosen. On one of its own pages the trigger
 * shows that page's name as the current tab. Absent while no module is on.
 */
function ProjectMoreTab({ projectId, onShown }: { projectId: string; onShown: () => void }) {
  const items = projectMoreItemsFor(useShellFeatures());
  const segment = useRouterState({ select: (state) => projectTabSegment(state.location.pathname) });
  const current = items.find((item) => item.segment === segment);
  const label = items.length === 0 ? null : (current?.label ?? "More");
  // Its width follows the label, and it can take or leave its place after the strip was drawn.
  useLayoutEffect(() => onShown(), [label, onShown]);
  if (label === null) return null;
  return (
    <li>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-project-tab="more"
          data-status={current ? "active" : undefined}
          aria-current={current ? "page" : undefined}
          className={cn(TAB_LINK_CLASS, "gap-1")}
        >
          {label}
          <ChevronDown aria-hidden="true" className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          {items.map((item) => (
            <DropdownMenuItem key={item.label} asChild className={MORE_ITEM_CLASS}>
              {item.segment === null ? (
                <Link to="/app/knowledge" search={{ scopeType: "project", projectId }}>
                  {item.label}
                </Link>
              ) : (
                <Link to={`/app/projects/$projectId/${item.segment}`} params={{ projectId }}>
                  {item.label}
                  {item === current ? <Check aria-hidden="true" className="ms-auto size-4 text-brand" /> : null}
                </Link>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

function ProjectTabList({
  projectId,
  tabs,
  discussion,
}: {
  projectId: string;
  tabs: readonly ProjectTab[];
  /** The Discussion tab; it says when it takes its place, because that moves the tabs after it. */
  discussion: (onShown: () => void) => ReactNode;
}) {
  const { listRef, edges, updateEdges, revealCurrentTab } = useCurrentTabInView(tabs);
  return (
    <ul
      ref={listRef}
      // A keyboard user tabbing into a partly hidden tab sees all of it.
      // Focus in the More menu bubbles here too, from outside the strip.
      onFocus={(event) => {
        if (event.currentTarget.contains(event.target)) revealTabInStrip(event.currentTarget, event.target);
      }}
      onScroll={updateEdges}
      data-slot="project-tabs"
      data-edge-fade={edges}
      className={cn(
        "relative -mb-px flex gap-4 overflow-x-auto [scrollbar-width:none] md:gap-6 md:overflow-visible",
        EDGE_FADE_CLASS[edges],
      )}
    >
      {tabs.map((tab) => (
        <Fragment key={tab.to}>
          <li>
            <Link
              data-project-tab={tab.segment}
              to={tab.to}
              params={{ projectId }}
              activeOptions={{ exact: tab.exact, includeSearch: false }}
              activeProps={{}}
              className={TAB_LINK_CLASS}
            >
              {tab.label}
            </Link>
          </li>
          {tab.segment === "" ? discussion(revealCurrentTab) : null}
        </Fragment>
      ))}
      <ProjectMoreTab projectId={projectId} onShown={revealCurrentTab} />
    </ul>
  );
}

/** The neutral project not-found (TASK-046 wording): never the id, never a name. */
function ProjectNotFound() {
  useShellNotFound();
  return (
    <main
      data-route-id={PROJECT_ROUTE_ID}
      data-project-state="not-found"
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-6">
        <BackToProjects />
        <h1 className="sr-only">Project</h1>
        <DataState
          state="not-available"
          title="This project is not available."
          description="It may not exist, or you may not have access to it."
          className="py-0"
        />
      </div>
    </main>
  );
}

export function ProjectLayout({ projectId, children }: { projectId: string; children: ReactNode }) {
  const projectQuery = useProject(projectId);
  if (isProjectNotFound(projectQuery.error)) {
    return <ProjectNotFound />;
  }
  return (
    <>
      <nav aria-label="Project" className="bg-background px-4 pt-6 md:px-6">
        <div className="flex w-full max-w-5xl flex-col gap-2">
          <BackToProjects />
          {projectQuery.data === undefined ? (
            // Holds the tab row's place (and hairline) until the project has loaded.
            <div aria-hidden="true" className="h-11 border-b border-border md:h-10" />
          ) : (
            <div className="border-b border-border">
              <ProjectTabList
                projectId={projectId}
                tabs={visibleProjectTabs(projectQuery.data.allowedActions.clientJourney.view)}
                discussion={(onShown) => (
                  <DiscussionTab
                    projectId={projectId}
                    projectName={projectQuery.data.name}
                    open={projectQuery.data.archivedAt === null && OPEN_LIFECYCLES.includes(projectQuery.data.lifecycle)}
                    onShown={onShown}
                  />
                )}
              />
            </div>
          )}
        </div>
      </nav>
      {children}
    </>
  );
}
