import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext, type Browser } from "@playwright/test";
import type {
  ArchiveProjectResponse,
  ClientDraftDeliverable,
  ClientJourneyDraft,
  ClientJourneyResponse,
  ClientPreviewResponse,
  ClientPublicationCommandResponse,
  ClientPublicationSummary,
  CreateShareLinkResponse,
  DeliverableCandidatesResponse,
  SaveClientDraftResponse,
} from "@dotteam/shared/contracts/client-journey";
import { OWNER_PERSONA, createInvitedMember, openPersonaApi, userIdOf } from "./helpers/session-personas";
import { addDays, addUrlEvidence, commandHeaders, transitionTask, wibToday } from "./task-detail-fixture";

// TASK-105 `public-journey-*` fixture: a fresh team with one invited Director
// and one Staff member, and one fresh project per screen, built, published
// and shared through the Worker's own HTTP routes. No seeded record is
// written and no row is inserted directly. Internal names carry
// `INTERNAL_MARK`, which must never reach `/p/*`. A share token exists only
// in `SharedJourney.path`: never put it in a test title, an assertion message
// or an artifact.

/** Marks every internal name (project, task, milestone, file, link label, person) of the fixture. */
export const INTERNAL_MARK = "Internal-only";

const DELIVERABLE_DIR = fileURLToPath(new URL("./fixtures/client-journey/", import.meta.url));

interface VersionedRow {
  id: string;
  version: number;
}

interface MilestoneRow extends VersionedRow {
  name: string;
}

export interface PublicJourneyCast {
  owner: APIRequestContext;
  director: APIRequestContext;
  staff: APIRequestContext;
  directorId: string;
  staffId: string;
  teamId: string;
  dispose(): Promise<void>;
}

/** One published project and the path its link serves. */
export interface SharedJourney {
  readonly projectId: string;
  readonly publication: ClientPublicationSummary;
  /** `/p/<token>`: a secret, see the file comment. */
  readonly path: string;
}

async function send<T>(
  api: APIRequestContext,
  method: "POST" | "PUT",
  path: string,
  data: unknown,
  label: string,
  status = 200,
): Promise<T> {
  const response = await api.fetch(path, { method, headers: commandHeaders(), data });
  // The body is shown only for an error envelope: a create answer can hold a share token.
  const detail = response.ok() ? "" : `: ${await response.text()}`;
  expect(response.status(), `${label}${detail}`).toBe(status);
  return (await response.json()) as T;
}

async function read<T>(api: APIRequestContext, path: string, label: string): Promise<T> {
  const response = await api.get(path);
  expect(response.status(), label).toBe(200);
  return (await response.json()) as T;
}

export async function createPublicJourneyCast(): Promise<PublicJourneyCast> {
  const [directorPersona, staffPersona] = [await createInvitedMember("director"), await createInvitedMember("staff")];
  const owner = await openPersonaApi(OWNER_PERSONA);
  const director = await openPersonaApi(directorPersona);
  const staff = await openPersonaApi(staffPersona);
  const [directorId, staffId] = [await userIdOf(director), await userIdOf(staff)];
  let team = (
    await send<{ team: VersionedRow }>(owner, "POST", "/api/v1/teams", { name: `Public Journey ${randomUUID().slice(0, 8)}` }, "team create", 201)
  ).team;
  for (const userId of [directorId, staffId]) {
    team = (
      await send<{ team: VersionedRow }>(owner, "POST", `/api/v1/teams/${team.id}/members`, { userId, expectedVersion: team.version }, "team member add")
    ).team;
  }
  return {
    owner,
    director,
    staff,
    directorId,
    staffId,
    teamId: team.id,
    dispose: async () => {
      await Promise.all([owner.dispose(), director.dispose(), staff.dispose()]);
    },
  };
}

async function projectVersion(api: APIRequestContext, projectId: string): Promise<number> {
  return (await read<{ project: VersionedRow }>(api, `/api/v1/projects/${projectId}`, "project detail")).project.version;
}

/** A fresh project of the cast's team, owned by its Director and already started. */
export async function createActiveProject(
  cast: PublicJourneyCast,
  options: { reportingMode?: "finite" | "retainer"; requiresOwnerApproval?: boolean; startInDays: number; targetInDays?: number },
): Promise<string> {
  const today = wibToday();
  const created = await send<{ project: VersionedRow }>(
    cast.owner,
    "POST",
    "/api/v1/projects",
    {
      name: `${INTERNAL_MARK} project ${randomUUID().slice(0, 8)}`,
      brief: `${INTERNAL_MARK} brief of a synthetic TASK-105 project.`,
      teamIds: [cast.teamId],
      ownerUserId: cast.directorId,
      startDate: addDays(today, options.startInDays),
      targetDate: options.targetInDays === undefined ? null : addDays(today, options.targetInDays),
      reportingMode: options.reportingMode ?? "finite",
      requiresOwnerApproval: options.requiresOwnerApproval ?? false,
    },
    "project create",
    201,
  );
  await changeLifecycle(cast.director, created.project.id, "start");
  return created.project.id;
}

export async function changeLifecycle(
  api: APIRequestContext,
  projectId: string,
  action: "start" | "complete",
): Promise<void> {
  const expectedVersion = await projectVersion(api, projectId);
  await send(api, "POST", `/api/v1/projects/${projectId}/lifecycle`, { action, expectedVersion }, `project ${action}`);
}

export interface PlannedMilestone {
  weight: number;
  inDays: number;
  /** `verified`: a required task is done and the milestone verified; `started`: its task is in progress. */
  work: "verified" | "started" | "none";
}

/** Baseline `v1` with the given milestones and the work behind each; returns the milestone ids in plan order. */
export async function createBaselineWithWork(
  cast: PublicJourneyCast,
  projectId: string,
  plan: readonly PlannedMilestone[],
): Promise<string[]> {
  const today = wibToday();
  const nameOf = (index: number) => `${INTERNAL_MARK} milestone ${index + 1}`;
  await send(
    cast.director,
    "POST",
    `/api/v1/projects/${projectId}/baselines`,
    {
      expectedVersion: await projectVersion(cast.director, projectId),
      addMilestones: plan.map((milestone, index) => ({
        name: nameOf(index),
        weight: milestone.weight,
        targetDate: addDays(today, milestone.inDays),
      })),
    },
    "baseline v1",
    201,
  );
  const milestonesPath = `/api/v1/projects/${projectId}/milestones`;
  const { milestones } = await read<{ milestones: MilestoneRow[] }>(cast.director, milestonesPath, "milestone plan");
  const ids: string[] = [];
  for (const [index, { work }] of plan.entries()) {
    const milestone = milestones.find((row) => row.name === nameOf(index))!;
    ids.push(milestone.id);
    if (work === "none") continue;
    const taskId = await createStartedTask(cast, projectId, `${INTERNAL_MARK} task ${index + 1}`);
    const linked = await send<{ milestone: VersionedRow }>(
      cast.director,
      "PUT",
      `${milestonesPath}/${milestone.id}/tasks`,
      { expectedVersion: milestone.version, add: [{ taskId, required: true }] },
      "milestone task link",
    );
    if (work === "verified") {
      await addUrlEvidence(cast.staff, taskId, `${INTERNAL_MARK} proof`);
      await transitionTask(cast.staff, taskId, "in_review");
      await transitionTask(cast.director, taskId, "done");
      await send(
        cast.director,
        "POST",
        `${milestonesPath}/${milestone.id}/verify`,
        { expectedVersion: linked.milestone.version },
        "milestone verify",
      );
    }
  }
  return ids;
}

/** A task assigned to the Staff member and moved to `in_progress` by them. */
async function createStartedTask(cast: PublicJourneyCast, projectId: string, title: string): Promise<string> {
  const { task } = await send<{ task: VersionedRow }>(
    cast.director,
    "POST",
    `/api/v1/projects/${projectId}/tasks`,
    { title, description: `${INTERNAL_MARK} description.`, assigneeUserId: cast.staffId },
    "task create",
    201,
  );
  await transitionTask(cast.director, task.id, "ready");
  await transitionTask(cast.staff, task.id, "in_progress");
  return task.id;
}

export async function addPeriodKpi(
  api: APIRequestContext,
  projectId: string,
  kpi: { name: string; periodStart: string; periodEnd: string; target: number; actual: number | null; unit: string; measurementSource: string },
): Promise<void> {
  await send(api, "POST", `/api/v1/projects/${projectId}/period-kpis`, kpi, "period KPI create", 201);
}

/** A PNG of a synthetic `fixtures/client-journey/*.svg` wireframe at the given pixel size (uploads take no SVG). */
export async function syntheticPng(browser: Browser, svgFile: string, size: { width: number; height: number }): Promise<Buffer> {
  const svg = await readFile(`${DELIVERABLE_DIR}${svgFile}`, "utf8");
  const page = await browser.newPage({ viewport: size });
  try {
    await page.setContent(
      `<body style="margin:0;background:#F8FAFC"><img style="display:block;width:100vw;height:100vh;object-fit:contain" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" alt=""></body>`,
    );
    await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
    return await page.screenshot({ type: "png" });
  } finally {
    await page.close();
  }
}

/** A one-page synthetic PDF. */
export const SYNTHETIC_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

export interface EvidenceFile {
  /** `png` or `pdf`; the stored name is `<INTERNAL_MARK>-<index>.<extension>`. */
  extension: "png" | "pdf";
  bytes: Buffer;
}

/** Uploads files as evidence of one task and returns their revision ids, as the deliverable picker lists them. */
export async function addDeliverableFiles(
  cast: PublicJourneyCast,
  projectId: string,
  files: readonly EvidenceFile[],
): Promise<string[]> {
  const taskId = await createStartedTask(cast, projectId, `${INTERNAL_MARK} artwork`);
  const revisionIds: string[] = [];
  for (const [index, file] of files.entries()) {
    const upload = await cast.staff.post(`/api/v1/files?filename=${INTERNAL_MARK}-${index + 1}.${file.extension}`, {
      headers: { ...commandHeaders(), "Content-Type": "application/octet-stream" },
      data: file.bytes,
    });
    expect(upload.status(), "file upload").toBe(201);
    const { revision } = (await upload.json()) as { revision: { id: string } };
    await send(
      cast.staff,
      "POST",
      `/api/v1/tasks/${taskId}/evidence`,
      { kind: "file_revision", fileRevisionId: revision.id, label: `${INTERNAL_MARK} file` },
      "file evidence",
      201,
    );
    revisionIds.push(revision.id);
  }
  const candidates = await read<DeliverableCandidatesResponse>(
    cast.director,
    `/api/v1/projects/${projectId}/client/deliverable-candidates`,
    "deliverable candidates",
  );
  expect(candidates.items.map((item) => item.fileRevisionId).sort()).toEqual([...revisionIds].sort());
  return revisionIds;
}

export function imageDeliverable(fileRevisionId: string, title: string, altText: string): ClientDraftDeliverable {
  return { kind: "file", fileRevisionId, title, altText };
}

export function pdfDeliverable(fileRevisionId: string, title: string): ClientDraftDeliverable {
  return { kind: "file", fileRevisionId, title, altText: "" };
}

/** Saves the whole draft, previews it and publishes exactly that preview as `api`. */
export async function publishDraft(
  api: APIRequestContext,
  projectId: string,
  draft: ClientJourneyDraft,
): Promise<ClientPublicationSummary> {
  const base = `/api/v1/projects/${projectId}/client`;
  const { journey } = await read<ClientJourneyResponse>(api, base, "client journey");
  await send<SaveClientDraftResponse>(api, "PUT", `${base}/draft`, { draft, expectedVersion: journey.draftVersion }, "draft save");
  const preview = await read<ClientPreviewResponse>(api, `${base}/preview`, "draft preview");
  const published = await send<ClientPublicationCommandResponse>(
    api,
    "POST",
    `${base}/publications`,
    { expectedVersion: preview.draftVersion, expectedSourceSignature: preview.sourceSignature },
    "publish",
    201,
  );
  expect(published.publication.status).toBe("current");
  return published.publication;
}

/** Withdraws one deliverable of `publication` by its published title. */
export async function withdrawDeliverable(
  api: APIRequestContext,
  projectId: string,
  publication: ClientPublicationSummary,
  title: string,
): Promise<void> {
  const asset = publication.deliverables.find((deliverable) => deliverable.title === title)!;
  const base = `/api/v1/projects/${projectId}/client`;
  const { journey } = await read<ClientJourneyResponse>(api, base, "client journey");
  await send(
    api,
    "POST",
    `${base}/publications/${publication.id}/assets/${asset.assetId}/withdraw`,
    { expectedVersion: journey.draftVersion, reason: `${INTERNAL_MARK} withdrawal reason` },
    "deliverable withdrawal",
  );
}

/** A new share link; `path` holds its once-shown token. */
export async function createShareLink(api: APIRequestContext, projectId: string): Promise<{ id: string; path: string }> {
  const { link, path } = await send<CreateShareLinkResponse>(
    api,
    "POST",
    `/api/v1/projects/${projectId}/share-links`,
    { label: `${INTERNAL_MARK} link label` },
    "share link create",
    201,
  );
  return { id: link.id, path };
}

/** Archives a closed project and keeps `linkId` as its `Final Handover` link (30 days by default). */
export async function archiveWithFinalHandover(
  api: APIRequestContext,
  projectId: string,
  linkId: string,
): Promise<ArchiveProjectResponse> {
  return send<ArchiveProjectResponse>(
    api,
    "POST",
    `/api/v1/projects/${projectId}/archive`,
    { expectedVersion: await projectVersion(api, projectId), finalHandover: { linkId } },
    "project archive",
  );
}
