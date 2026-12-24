import { SHARE_LINK_ACTIVE_MAX, type ShareLinkListResponse, type ShareLinkView } from "@dotteam/shared/contracts/client-journey";
import type { ProjectDetail } from "@dotteam/shared/contracts/projects";
import { Link } from "@tanstack/react-router";
import { Archive, TriangleAlert } from "lucide-react";
import { useCallback, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { DataState } from "@/components/data-state/data-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useCurrentPubVersion, useRefreshSharing, useShareLinks } from "../../api/client-sharing";
import { useProject } from "../../api/projects";
import { formatWibInstant } from "../../lib/format";
import { formatCadence } from "../project-overview/project-format";
import { ArchiveDialog, UnarchiveDialog } from "./archive-dialogs";
import { CadenceDialog } from "./cadence-dialog";
import { NewLinkDialog } from "./new-link-dialog";
import { RevokeAllDialog, RevokeLinkDialog, REVOKE_LIMIT_NOTE } from "./revoke-dialogs";
import { ShareLinkTable, type OnLinkAction } from "./share-link-table";
import { linkSlots } from "./sharing-logic";

// UI-10 Sharing (`ui.client-sharing`, TASK-104): share links, publication
// cadence, archive and unarchive of one project. The client layout already
// checked `clientJourney.view`; controls follow `allowedActions.clientJourney`.
// Revoking stays available while the project is archived; everything else is
// read-only then. One dialog is mounted at a time, only while it is open.

type OpenDialog =
  | { kind: "create" | "revoke-all" | "cadence" | "archive" | "unarchive" }
  | { kind: "rotate" | "revoke"; link: ShareLinkView };

const BUTTON = "h-11 md:h-9";

export function ClientSharingPage({ projectId, routeId }: { projectId: string; routeId: string }) {
  const projectQuery = useProject(projectId);
  const linksQuery = useShareLinks(projectId);
  const pubVersionQuery = useCurrentPubVersion(projectId);
  const currentPubVersion = pubVersionQuery.data;
  const refresh = useRefreshSharing(projectId);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const linksHeading = useRef<HTMLHeadingElement>(null);
  const project = projectQuery.data;
  const list = linksQuery.data;

  const open = useCallback((next: OpenDialog, element: HTMLElement) => {
    trigger.current = element;
    setDialog(next);
  }, []);
  const openLinkAction = useCallback<OnLinkAction>((kind, link, element) => open({ kind, link }, element), [open]);

  /** The control that opened the dialog, or the links heading when the change removed or disabled it. */
  function returnFocus() {
    const element = trigger.current;
    const usable = element?.isConnected === true && !element.matches(":disabled");
    (usable ? element : linksHeading.current)?.focus();
  }

  async function loadLinks() {
    const result = await linksQuery.refetch();
    return result.isError ? undefined : result.data?.items;
  }

  async function reload(): Promise<ProjectDetail | undefined> {
    // The archive dialog names the current version, so a `409` reload waits for it too.
    const [links, fresh, pubVersion] = await Promise.all([
      loadLinks(),
      projectQuery.refetch(),
      pubVersionQuery.refetch(),
    ]);
    return links === undefined || fresh.isError || pubVersion.isError ? undefined : fresh.data;
  }

  let content: ReactNode;
  if (project === undefined || list === undefined) {
    const failed = project === undefined ? projectQuery : linksQuery;
    content = failed.isError ? (
      <DataState
        state="error"
        title="Sharing could not be loaded."
        onRetry={() => void failed.refetch()}
        retrying={failed.isFetching}
        className="py-0"
      />
    ) : (
      <DataState
        state="loading"
        label="Loading links…"
        className="py-0 [&_[data-slot=skeleton]]:animate-none"
      />
    );
  } else {
    content = (
      <>
        {project.archivedAt !== null ? (
          <ArchivedNotice
            archivedAt={project.archivedAt}
            onUnarchive={
              project.allowedActions.clientJourney.unarchive
                ? (element) => open({ kind: "unarchive" }, element)
                : undefined
            }
          />
        ) : currentPubVersion === null ? (
          <NothingPublishedWarning projectId={projectId} />
        ) : null}
        <LinksSection
          project={project}
          list={list}
          onOpen={open}
          onLinkAction={openLinkAction}
          headingRef={linksHeading}
        />
        <CadenceSection project={project} onOpen={open} />
        {project.archivedAt === null ? <ArchiveSection project={project} onOpen={open} /> : null}
      </>
    );
  }

  return (
    <main
      data-route-id={routeId}
      data-client-page="sharing"
      data-sharing-state={
        project !== undefined && list !== undefined
          ? "ready"
          : projectQuery.isError || linksQuery.isError
            ? "error"
            : "loading"
      }
      className="flex flex-col gap-6 bg-background px-4 py-6 md:px-6"
    >
      <div className="flex w-full max-w-5xl flex-col gap-8">
        <div className="flex flex-col gap-1">
          <p data-slot="client-project-name" className="text-sm text-text-secondary [overflow-wrap:anywhere]">
            {project?.name ?? "\u00a0"}
          </p>
          <h1 className="text-2xl leading-8 font-semibold text-foreground">Sharing</h1>
        </div>
        {content}
      </div>
      {dialog !== null && project !== undefined && list !== undefined ? (
        <SharingDialogs
          dialog={dialog}
          list={list}
          currentPubVersion={currentPubVersion}
          loadLinks={loadLinks}
          project={project}
          reload={reload}
          refresh={refresh}
          returnFocus={returnFocus}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </main>
  );
}

function SharingDialogs({
  dialog,
  list,
  currentPubVersion,
  loadLinks,
  ...shared
}: {
  dialog: OpenDialog;
  list: ShareLinkListResponse;
  currentPubVersion: number | null | undefined;
  loadLinks: () => Promise<readonly ShareLinkView[] | undefined>;
  project: ProjectDetail;
  reload: () => Promise<ProjectDetail | undefined>;
  refresh: () => Promise<void>;
  returnFocus: () => void;
  onClose: () => void;
}) {
  switch (dialog.kind) {
    case "create":
    case "rotate":
      return (
        <NewLinkDialog
          {...shared}
          rotated={dialog.kind === "rotate" ? dialog.link : null}
          links={list.items}
          loadLinks={loadLinks}
          published={currentPubVersion !== null}
        />
      );
    case "revoke":
      return (
        <RevokeLinkDialog {...shared} link={list.items.find((link) => link.id === dialog.link.id) ?? dialog.link} />
      );
    case "revoke-all":
      return <RevokeAllDialog {...shared} activeCount={list.activeCount} />;
    case "cadence":
      return <CadenceDialog {...shared} />;
    case "archive":
      return (
        <ArchiveDialog
          {...shared}
          links={list.items}
          activeCount={list.activeCount}
          currentPubVersion={currentPubVersion}
        />
      );
    case "unarchive":
      return <UnarchiveDialog {...shared} />;
  }
}

type OnOpen = (dialog: OpenDialog, trigger: HTMLElement) => void;

function ArchivedNotice({
  archivedAt,
  onUnarchive,
}: {
  archivedAt: string;
  onUnarchive?: (trigger: HTMLElement) => void;
}) {
  return (
    <section
      aria-label="Archived project"
      data-slot="archived-notice"
      className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 md:flex-row md:items-start md:justify-between"
    >
      <div className="flex gap-3">
        <Archive aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-secondary" />
        <div className="flex flex-col gap-1 text-sm">
          <p className="font-medium text-foreground">
            Archived on <time dateTime={archivedAt}>{formatWibInstant(archivedAt)}</time>
          </p>
          <p className="text-text-secondary">
            Links can still be revoked. Creating links and changing the cadence need an unarchived project.
          </p>
        </div>
      </div>
      {onUnarchive ? (
        <Button
          type="button"
          variant="outline"
          aria-haspopup="dialog"
          className={BUTTON}
          onClick={(event) => onUnarchive(event.currentTarget)}
        >
          Unarchive project
        </Button>
      ) : null}
    </section>
  );
}

function NothingPublishedWarning({ projectId }: { projectId: string }) {
  return (
    <Alert role="note" data-slot="nothing-published" className="[&>svg]:text-warning-text">
      <TriangleAlert aria-hidden="true" />
      <AlertTitle>Nothing is published</AlertTitle>
      <AlertDescription className="text-text-secondary">
        <p>
          Links show an &quot;unavailable&quot; page until a version is published on{" "}
          <Link
            to="/app/projects/$projectId/client"
            params={{ projectId }}
            className="font-medium text-brand underline underline-offset-4"
          >
            Publication
          </Link>
          .
        </p>
      </AlertDescription>
    </Alert>
  );
}

function LinksSection({
  project,
  list,
  onOpen,
  onLinkAction,
  headingRef,
}: {
  project: ProjectDetail;
  list: ShareLinkListResponse;
  onOpen: OnOpen;
  onLinkAction: OnLinkAction;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const headingId = useId();
  const limitId = useId();
  const canCreate = project.allowedActions.clientJourney.manageLinks && project.archivedAt === null;
  const slots = linkSlots(list);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="flex flex-col gap-1">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            className="rounded-sm text-lg font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Share links
          </h2>
          <p id={limitId} data-slot="link-slots" className="text-sm text-text-secondary">
            {slots.inUse} of {SHARE_LINK_ACTIVE_MAX} links in use
            {slots.expired > 0 ? `, including ${slots.expired} expired` : ""}.
            {slots.full && canCreate
              ? " Revoke a link to create another one. Expired links count until they are revoked."
              : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 max-md:[&>button]:flex-1">
          <Button
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            disabled={list.activeCount === 0}
            className={BUTTON}
            onClick={(event) => onOpen({ kind: "revoke-all" }, event.currentTarget)}
          >
            Revoke all
          </Button>
          {canCreate ? (
            <Button
              type="button"
              aria-haspopup="dialog"
              aria-describedby={slots.full ? limitId : undefined}
              disabled={slots.full}
              className={BUTTON}
              onClick={(event) => onOpen({ kind: "create" }, event.currentTarget)}
            >
              Create link
            </Button>
          ) : null}
        </div>
      </div>
      {list.items.length === 0 ? (
        <DataState
          state="empty"
          title="No links yet"
          description={
            canCreate
              ? "Create a link to share the client page. The client needs no account."
              : "No link was created before this project was archived."
          }
          className="rounded-lg border border-border p-4"
        />
      ) : (
        <ShareLinkTable links={list.items} canRotate={canCreate} onAction={onLinkAction} />
      )}
      <p className="text-sm text-text-secondary">{REVOKE_LIMIT_NOTE}</p>
    </section>
  );
}

/** One setting with its action beside it (cadence, archive). */
function SettingSection({
  title,
  slot,
  children,
  action,
}: {
  title: string;
  slot: string;
  children: ReactNode;
  action: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-slot={slot}
      className="flex flex-col gap-3 border-t border-border pt-6 md:flex-row md:items-start md:justify-between md:gap-6"
    >
      <div className="flex max-w-prose flex-col gap-1 text-sm">
        <h2 id={headingId} className="text-lg font-semibold text-foreground">
          {title}
        </h2>
        {children}
      </div>
      {action}
    </section>
  );
}

function CadenceSection({ project, onOpen }: { project: ProjectDetail; onOpen: OnOpen }) {
  return (
    <SettingSection
      title="Update cadence"
      slot="cadence"
      action={
        project.archivedAt === null && project.allowedActions.clientJourney.manageLinks ? (
          <Button
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            className={BUTTON}
            onClick={(event) => onOpen({ kind: "cadence" }, event.currentTarget)}
          >
            Change cadence
          </Button>
        ) : null
      }
    >
      <p className="font-medium text-foreground">{formatCadence(project.publicationCadenceDays)}</p>
      <p className="text-text-secondary">
        Without a new publication in that time, the client page says it is awaiting an update.
      </p>
    </SettingSection>
  );
}

function ArchiveSection({ project, onOpen }: { project: ProjectDetail; onOpen: OnOpen }) {
  const canArchive = project.allowedActions.clientJourney.archive;
  return (
    <SettingSection
      title="Archive project"
      slot="archive"
      action={
        canArchive ? (
          <Button
            type="button"
            variant="outline"
            aria-haspopup="dialog"
            className={BUTTON}
            onClick={(event) => onOpen({ kind: "archive" }, event.currentTarget)}
          >
            Archive project
          </Button>
        ) : null
      }
    >
      <p className="text-text-secondary">
        {canArchive
          ? "Takes the project out of the project list and revokes its links. You can keep one as a Final Handover link."
          : "Available once the project is completed or canceled."}
      </p>
    </SettingSection>
  );
}
