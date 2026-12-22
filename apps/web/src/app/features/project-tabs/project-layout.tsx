import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { DataState } from "@/components/data-state/data-state";
import { ApiError } from "../../api/client";
import { useProject } from "../../api/projects";
import { useShellNotFound } from "../shell/shell-not-found";

// Project layout (`ui.project-tabs`, TASK-055, TASK-077) around every
// `/app/projects/$projectId/*` page: the way back to Projects and the five
// text tabs Overview, Tasks, Updates, Timeline and Handovers (B02-L2-21,
// B03-L2-14), above the routed tab page, which owns the page's `<main>`.
// Below 768 px the five tabs are wider than the screen, so the tab strip
// scrolls sideways on its own (each tab stays a 44 px target) and the page
// never does. The layout reads the same project
// detail query as the overview (one cached request). A `404` from it — on
// the first load or on a background refetch over cached data — replaces the
// whole subtree with the neutral not-found: no tabs, no project data, no id.
// Tabs appear only once the project has loaded, so they never render for a
// hidden project.

/**
 * `data-route-id` of the project overview and of the project not-found: the
 * project route itself (the URL `/app/projects/$projectId`), kept from
 * TASK-046 so the deep link keeps its test hook.
 */
export const PROJECT_ROUTE_ID = "/app/projects/$projectId";

const PROJECT_TABS = [
  { label: "Overview", to: "/app/projects/$projectId", exact: true },
  { label: "Tasks", to: "/app/projects/$projectId/tasks", exact: false },
  { label: "Updates", to: "/app/projects/$projectId/updates", exact: false },
  { label: "Timeline", to: "/app/projects/$projectId/timeline", exact: false },
  { label: "Handovers", to: "/app/projects/$projectId/handovers", exact: false },
] as const;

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
 * whole; the page itself never scrolls for it.
 */
function revealTabInStrip(list: HTMLUListElement, tab: HTMLElement): void {
  if (list.scrollWidth <= list.clientWidth) return;
  // The list is the tab's offset parent (`relative`), so this is its place in the strip.
  const start = tab.offsetLeft;
  const end = start + tab.offsetWidth;
  if (start < list.scrollLeft) {
    list.scrollLeft = start;
  } else if (end > list.scrollLeft + list.clientWidth) {
    list.scrollLeft = end - list.clientWidth;
  }
}

/** Keeps the current tab in the strip's view after each navigation. */
function useCurrentTabInView() {
  const listRef = useRef<HTMLUListElement>(null);
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // The tab of the path's last segment (`…/handovers`), else Overview: read
  // from the path, not from the links' active state, which can settle a
  // render after the list mounts.
  const lastSegment = pathname.replace(/\/+$/, "").split("/").at(-1);
  const currentIndex = Math.max(
    0,
    PROJECT_TABS.findIndex((tab) => tab.to.endsWith(`/${lastSegment}`)),
  );
  useLayoutEffect(() => {
    const list = listRef.current;
    const current = list?.querySelectorAll<HTMLElement>("li > a")[currentIndex];
    if (list && current) revealTabInStrip(list, current);
  }, [currentIndex]);
  return listRef;
}

function ProjectTabList({ projectId }: { projectId: string }) {
  const listRef = useCurrentTabInView();
  return (
    <ul
      ref={listRef}
      // A keyboard user tabbing into a partly hidden tab sees all of it.
      onFocus={(event) => revealTabInStrip(event.currentTarget, event.target)}
      data-slot="project-tabs"
      className="relative -mb-px flex gap-4 overflow-x-auto [scrollbar-width:none] md:gap-6 md:overflow-visible"
    >
      {PROJECT_TABS.map((tab) => (
        <li key={tab.to}>
          <Link
            to={tab.to}
            params={{ projectId }}
            activeOptions={{ exact: tab.exact, includeSearch: false }}
            activeProps={{}}
            className={TAB_LINK_CLASS}
          >
            {tab.label}
          </Link>
        </li>
      ))}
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
              <ProjectTabList projectId={projectId} />
            </div>
          )}
        </div>
      </nav>
      {children}
    </>
  );
}
