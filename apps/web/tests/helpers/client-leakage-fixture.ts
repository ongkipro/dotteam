import {
  emptyClientJourneyDraft,
  type ArchiveProjectInput,
  type ArchiveProjectResponse,
  type ClientJourneyDraft,
  type ClientJourneyResponse,
  type ClientPreviewResponse,
  type ClientPublicationCommandResponse,
  type CreateShareLinkResponse,
  type RevokeAllShareLinksResponse,
  type ShareLinkListResponse,
  type ShareLinkView,
} from "@dotteam/shared/contracts/client-journey";
import { resetClientJourneyTables } from "./db-client-journey-reset";
import { TEST_OWNER } from "./auth-fixtures";
import { deleteAllObjects, sendUpload, syntheticPdf, syntheticPng, type UploadedFileBody } from "./files-fixtures";
import {
  planApi,
  setupPlanApiFixture,
  wibDateOffset,
  type PlanApiFixture,
  type PlanApiMember,
} from "./milestone-fixture";

// Synthetic TASK-106 world: client projects written only through the HTTP
// API (identities come from the TASK-081 fixture). Every free-text source of a
// project that the client journey does not allowlist holds a private sentinel
// of its own, so a leak names its source; every text a leader publishes is a
// registered public text, so a page can be compared with exactly the texts it
// may show. No sentinel is a real person, file or address.

/** One seeded text. `core` survives URL, HTML and JSON encoding, `text` is what is stored. */
export interface SeededText {
  readonly source: string;
  readonly visibility: "private" | "public";
  readonly core: string;
  readonly text: string;
}

export interface LeakageWorld {
  readonly people: PlanApiFixture;
  /** Every seeded text by source, for all projects. */
  readonly texts: Map<string, SeededText>;
  /** Every share token issued, by link label source. */
  readonly tokens: Map<string, string>;
}

export interface LeakageFile {
  readonly fileId: string;
  readonly revisionId: string;
  readonly bytes: Uint8Array;
}

export interface PublishedJourney {
  readonly label: string;
  readonly publicationId: string;
  readonly pubVersion: number;
  readonly assets: { readonly image: string; readonly pdf: string; readonly link: string };
  readonly image: LeakageFile;
  readonly pdf: LeakageFile;
  /** A newer private revision of the image's file, uploaded before the publish. */
  readonly replacement: LeakageFile;
}

export interface LeakageProject {
  readonly key: string;
  readonly leader: PlanApiMember;
  readonly projectId: string;
  readonly teamId: string;
  readonly taskId: string;
  readonly blockedTaskId: string;
  readonly postedUpdateId: string;
  readonly draftUpdateId: string;
  readonly handoverId: string;
  /** Internal milestone ids: two shown to the client, one hidden. */
  readonly milestones: { readonly kickoff: string; readonly launch: string; readonly hidden: string };
  /** Evidence of the project that no publication ever pins. */
  readonly unpublishedFile: LeakageFile;
}

export interface IssuedLink {
  readonly link: ShareLinkView;
  readonly token: string;
}

/** Characters that HTML, JSON and URLs encode, behind the encoding-proof core. */
const ENCODED_TAIL = ` <i>&amp; "x" 'é'`;

function register(world: LeakageWorld, entry: SeededText): string {
  const known = world.texts.get(entry.source);
  if (known !== undefined && known.text !== entry.text) {
    throw new Error(`two texts for ${entry.source}`);
  }
  world.texts.set(entry.source, entry);
  return entry.text;
}

/** Registers and returns the private sentinel of `source` in project `key`. */
export function privateText(world: LeakageWorld, key: string, source: string): string {
  const core = `Leak-${key}-${source}~`;
  return register(world, { source: `${key} ${source}`, visibility: "private", core, text: `${core}${ENCODED_TAIL}` });
}

function privateFileName(world: LeakageWorld, key: string, source: string, extension: string): string {
  const core = `Leak-${key}-${source}~`;
  return register(world, { source: `${key} ${source}`, visibility: "private", core, text: `${core} & 'é.${extension}` });
}

function urlText(world: LeakageWorld, key: string, source: string, visibility: SeededText["visibility"]): string {
  const core = `${visibility === "public" ? "public" : "leak"}-${key}-${source}.example.com`.toLowerCase();
  return register(world, { source: `${key} ${source}`, visibility, core, text: `https://${core}/review?a=1&b=2` });
}

/** Registers and returns a text that a leader publishes in project `key`. */
export function publicText(world: LeakageWorld, key: string, source: string): string {
  const core = `Public-${key}-${source}~`;
  return register(world, { source: `${key} ${source}`, visibility: "public", core, text: `${core} <i>&amp;</i> "x"` });
}

/** Fields of one published version that its page shows, by source suffix. */
const PAGE_FIELDS = [
  "headline",
  "objective",
  "summary",
  "details",
  "next-action",
  "contact-name",
  "contact-channel",
  "kickoff-title",
  "launch-title",
  "image-title",
  "image-alt",
  "pdf-title",
  "link-title",
  "link-url",
] as const;
type PageField = (typeof PAGE_FIELDS)[number] | "risk-note";

/** Sources a page of version `label` shows, without `omitted` and with earlier versions' release-log entries. */
export function pageSources(
  project: LeakageProject,
  label: string,
  options: { log?: readonly string[]; omitted?: readonly PageField[]; added?: readonly PageField[] } = {},
): string[] {
  const own = [...PAGE_FIELDS.filter((field) => !options.omitted?.includes(field)), ...(options.added ?? [])];
  return [
    ...own.map((field) => `${project.key} ${label}.${field}`),
    ...(options.log ?? []).flatMap((entry) => [`${project.key} ${entry}.headline`, `${project.key} ${entry}.summary`]),
  ].sort();
}

/** Signs in the synthetic members; their names, emails and a check-in note are private texts. */
export async function setupLeakageWorld(): Promise<LeakageWorld> {
  await resetClientJourneyTables();
  await deleteAllObjects();
  const people = await setupPlanApiFixture();
  const world: LeakageWorld = { people, texts: new Map(), tokens: new Map() };
  for (const [role, member] of Object.entries(people) as [string, PlanApiMember][]) {
    const email = role === "owner" ? TEST_OWNER.email : `${member.userId}@dotteam.test`;
    register(world, { source: `person ${role} name`, visibility: "private", core: member.name, text: member.name });
    register(world, { source: `person ${role} email`, visibility: "private", core: email, text: email });
  }
  await call(people.directorDelivery, "PUT", "/checkins/today", { note: privateText(world, "person", "check-in-note") });
  return world;
}

export type LeakageMethod = "GET" | "POST" | "PUT" | "PATCH";

/** One API call as `member`, with a fresh idempotency key on writes. */
export function api(member: PlanApiMember, method: LeakageMethod, path: string, body?: unknown): Promise<Response> {
  return planApi(member, `/api/v1${path}`, {
    method,
    body,
    idempotencyKey: method === "GET" ? null : `leak-${crypto.randomUUID()}`,
  });
}

/** The JSON body of a successful call; anything else throws with the answer. */
export async function call<Body>(member: PlanApiMember, method: LeakageMethod, path: string, body?: unknown): Promise<Body> {
  const response = await api(member, method, path, body);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  }
  return JSON.parse(text) as Body;
}

export async function projectVersion(project: Pick<LeakageProject, "leader" | "projectId">): Promise<number> {
  const { project: detail } = await call<{ project: { version: number } }>(project.leader, "GET", `/projects/${project.projectId}`);
  return detail.version;
}

/** A `POST` on the project that takes its current version. */
export async function projectCommand<Body = unknown>(
  project: Pick<LeakageProject, "leader" | "projectId">,
  path: string,
  body: object,
): Promise<Body> {
  return call<Body>(project.leader, "POST", `/projects/${project.projectId}${path}`, {
    ...body,
    expectedVersion: await projectVersion(project),
  });
}

function withText(bytes: Uint8Array, text: string): Uint8Array {
  bytes.set(new TextEncoder().encode(text), 16);
  return bytes;
}

/** Uploads bytes that carry `content`; `fileId` adds a revision to an existing file. */
async function upload(
  leader: PlanApiMember,
  filename: string,
  type: "png" | "pdf",
  content: string,
  fileId?: string,
): Promise<LeakageFile> {
  const bytes = withText(type === "png" ? syntheticPng() : syntheticPdf(), content);
  const response = await sendUpload({ cookie: leader.cookie, filename, body: bytes, fileId });
  if (response.status !== 201) {
    throw new Error(`upload answered ${response.status}: ${await response.text()}`);
  }
  const body = (await response.json()) as UploadedFileBody;
  return { fileId: body.file.id, revisionId: body.revision.id, bytes };
}

async function addEvidence(leader: PlanApiMember, taskId: string, file: LeakageFile, label?: string): Promise<void> {
  await call(leader, "POST", `/tasks/${taskId}/evidence`, {
    kind: "file_revision",
    fileRevisionId: file.revisionId,
    ...(label === undefined ? {} : { label }),
  });
}

interface Item {
  id: string;
  version: number;
}

/**
 * A started finite project of `leader` with one private sentinel in every
 * internal free-text source: project, teams, plan, tasks, checklist,
 * evidence, files, blockers, comments, updates, health, lifecycle and
 * handover. Nothing is published yet.
 */
export async function createLeakageProject(world: LeakageWorld, key: string, leader: PlanApiMember): Promise<LeakageProject> {
  const { owner } = world.people;
  const secret = (source: string) => privateText(world, key, source);

  const createTeam = async (source: string): Promise<Item> => {
    const { team, version } = await call<{ team: Item; version: number }>(owner, "POST", "/teams", { name: secret(source) });
    return { id: team.id, version };
  };
  const team = await createTeam("team-name");
  const receivingTeam = await createTeam("receiving-team-name");
  await call(owner, "POST", `/teams/${team.id}/members`, { userId: leader.userId, expectedVersion: team.version });

  const { project: created } = await call<{ project: Item }>(owner, "POST", "/projects", {
    name: secret("project-name"),
    brief: secret("project-brief"),
    teamIds: [team.id, receivingTeam.id],
    ownerUserId: leader.userId,
    startDate: wibDateOffset(-20),
    targetDate: wibDateOffset(40),
  });
  const projectId = created.id;
  const root = { leader, projectId };
  await projectCommand(root, "/lifecycle", { action: "start" });
  await projectCommand(root, "/lifecycle", { action: "pause", reason: secret("lifecycle-reason"), nextReviewDate: wibDateOffset(5) });
  await projectCommand(root, "/lifecycle", { action: "resume" });

  const plan = (names: string[]) =>
    names.map((name) => ({ name: secret(`milestone-${name}`), criteria: secret(`criteria-${name}`), weight: 1, targetDate: wibDateOffset(30) }));
  await projectCommand(root, "/baselines", { addMilestones: plan(["kickoff", "launch"]) });
  await projectCommand(root, "/baselines", { addMilestones: plan(["hidden"]), reason: secret("baseline-reason") });
  const { milestones } = await call<{ milestones: (Item & { name: string })[] }>(leader, "GET", `/projects/${projectId}/milestones`);
  const milestoneId = (name: string) => {
    const found = milestones.find((row) => row.name === secret(`milestone-${name}`));
    if (found === undefined) throw new Error(`milestone ${name} missing`);
    return found.id;
  };

  const createTask = async (source: string): Promise<Item> => {
    const { task, version } = await call<{ task: Item; version: number }>(leader, "POST", `/projects/${projectId}/tasks`, {
      title: secret(`${source}-title`),
      description: secret(`${source}-description`),
      assigneeUserId: leader.userId,
    });
    return { id: task.id, version };
  };
  const taskVersion = async (taskId: string) =>
    (await call<{ task: Item }>(leader, "GET", `/tasks/${taskId}`)).task.version;
  const task = await createTask("task");
  const blockedTask = await createTask("blocked-task");
  await call(leader, "POST", `/tasks/${blockedTask.id}/dependencies`, {
    predecessorTaskId: task.id,
    expectedVersion: blockedTask.version,
  });
  await call(leader, "POST", `/tasks/${blockedTask.id}/transitions`, { to: "ready", expectedVersion: await taskVersion(blockedTask.id) });
  await call(leader, "POST", `/tasks/${blockedTask.id}/transitions`, {
    to: "in_progress",
    dependencyOverrideReason: secret("dependency-override-reason"),
    expectedVersion: await taskVersion(blockedTask.id),
  });
  await call(leader, "POST", `/tasks/${task.id}/checklist`, { label: secret("checklist-label") });
  await call(leader, "POST", `/tasks/${task.id}/evidence`, {
    kind: "external_url",
    url: urlText(world, key, "evidence-url", "private"),
    label: secret("evidence-label"),
  });
  const unpublishedFile = await upload(leader, privateFileName(world, key, "unpublished-file-name", "png"), "png", secret("unpublished-file-bytes"));
  await addEvidence(leader, task.id, unpublishedFile, secret("file-evidence-label"));

  const raiseBlocker = async (source: string) =>
    call<{ blocker: Item }>(leader, "POST", `/tasks/${task.id}/blockers`, {
      impact: secret(`${source}-impact`),
      nextAction: secret(`${source}-next-action`),
      followUpDate: wibDateOffset(3),
    });
  await raiseBlocker("open-blocker");
  const { blocker } = await raiseBlocker("resolved-blocker");
  await call(leader, "POST", `/blockers/${blocker.id}/resolve`, {
    resolutionReason: secret("blocker-resolution-reason"),
    expectedVersion: blocker.version,
  });

  const { comment } = await call<{ comment: Item }>(leader, "POST", `/tasks/${task.id}/comments`, { body: secret("task-comment") });
  await call(leader, "POST", `/tasks/${task.id}/comments`, { body: secret("task-reply"), replyToCommentId: comment.id });
  let assignment = await call<{ version: number }>(leader, "POST", `/comments/${comment.id}/assign`, { assigneeUserId: leader.userId });
  assignment = await call(leader, "POST", `/comments/${comment.id}/assignment/resolve`, { expectedVersion: assignment.version });
  await call(leader, "POST", `/comments/${comment.id}/assignment/reopen`, {
    expectedVersion: assignment.version,
    reason: secret("comment-reopen-reason"),
  });

  const createUpdate = async (source: string): Promise<Item> => {
    const { update, version } = await call<{ update: Item; version: number }>(leader, "POST", `/projects/${projectId}/updates`, {
      periodStart: wibDateOffset(-6),
      periodEnd: wibDateOffset(0),
      summary: secret(`${source}-summary`),
      activeWork: secret(`${source}-active-work`),
      nextSteps: secret(`${source}-next-steps`),
    });
    return { id: update.id, version };
  };
  const draftUpdate = await createUpdate("update-draft");
  const postedUpdate = await createUpdate("update-posted");
  await call(leader, "POST", `/updates/${postedUpdate.id}/post`, { expectedVersion: postedUpdate.version });
  await call(leader, "POST", `/updates/${postedUpdate.id}/comments`, { body: secret("update-comment") });

  const { handover, version: handoverVersion } = await call<{ handover: Item; version: number }>(
    leader,
    "POST",
    `/projects/${projectId}/handovers`,
    {
      title: secret("handover-title"),
      sendingTeamId: team.id,
      receivingTeamId: receivingTeam.id,
      deliverables: secret("handover-deliverables"),
      acceptanceCriteria: secret("handover-criteria"),
      pendingItems: secret("handover-pending-items"),
    },
  );
  const offered = await call<{ version: number }>(leader, "POST", `/handovers/${handover.id}/offer`, { expectedVersion: handoverVersion });
  await call(owner, "POST", `/handovers/${handover.id}/request-changes`, {
    expectedVersion: offered.version,
    reason: secret("handover-change-reason"),
  });

  const project: LeakageProject = {
    key,
    leader,
    projectId,
    teamId: team.id,
    taskId: task.id,
    blockedTaskId: blockedTask.id,
    postedUpdateId: postedUpdate.id,
    draftUpdateId: draftUpdate.id,
    handoverId: handover.id,
    milestones: { kickoff: milestoneId("kickoff"), launch: milestoneId("launch"), hidden: milestoneId("hidden") },
    unpublishedFile,
  };
  await overrideHealth(world, project, "on_track");
  return project;
}

/** A started retainer project of the `owner` with one KPI; its KPI texts are allowlisted, so they are public texts. */
export async function createRetainerProject(
  world: LeakageWorld,
  key: string,
): Promise<Pick<LeakageProject, "key" | "leader" | "projectId">> {
  const { owner } = world.people;
  const { team } = await call<{ team: Item }>(owner, "POST", "/teams", { name: privateText(world, key, "team-name") });
  const { project } = await call<{ project: Item }>(owner, "POST", "/projects", {
    name: privateText(world, key, "project-name"),
    brief: privateText(world, key, "project-brief"),
    teamIds: [team.id],
    ownerUserId: owner.userId,
    reportingMode: "retainer",
  });
  const root = { leader: owner, projectId: project.id };
  await projectCommand(root, "/lifecycle", { action: "start" });
  await call(owner, "POST", `/projects/${project.id}/period-kpis`, {
    name: publicText(world, key, "kpi-name"),
    periodStart: wibDateOffset(-10),
    periodEnd: wibDateOffset(10),
    target: 40,
    unit: publicText(world, key, "kpi-unit"),
    measurementSource: publicText(world, key, "kpi-source"),
  });
  return { ...root, key };
}

export function clientPath(project: Pick<LeakageProject, "projectId">, suffix = ""): string {
  return `/projects/${project.projectId}/client${suffix}`;
}

export async function readJourney(project: Pick<LeakageProject, "leader" | "projectId">): Promise<ClientJourneyResponse["journey"]> {
  return (await call<ClientJourneyResponse>(project.leader, "GET", clientPath(project))).journey;
}

export async function saveDraft(project: Pick<LeakageProject, "leader" | "projectId">, draft: ClientJourneyDraft): Promise<void> {
  const { draftVersion } = await readJourney(project);
  await call(project.leader, "PUT", clientPath(project, "/draft"), { draft, expectedVersion: draftVersion });
}

/** Previews and publishes the stored draft. */
export async function publishDraft(
  project: Pick<LeakageProject, "leader" | "projectId">,
  changeNote?: string,
): Promise<ClientPublicationCommandResponse["publication"]> {
  const preview = await call<ClientPreviewResponse>(project.leader, "GET", clientPath(project, "/preview"));
  const { publication } = await call<ClientPublicationCommandResponse>(project.leader, "POST", clientPath(project, "/publications"), {
    expectedVersion: preview.draftVersion,
    expectedSourceSignature: preview.sourceSignature,
    ...(changeNote === undefined ? {} : { changeNote }),
  });
  return publication;
}

type TextOf = (field: PageField) => string;

function draftOf(
  project: LeakageProject,
  text: TextOf,
  url: string,
  hidden: { title: string; riskNote: string },
  files: Pick<VersionFiles, "image" | "pdf">,
): ClientJourneyDraft {
  return {
    ...emptyClientJourneyDraft(),
    headline: text("headline"),
    objective: text("objective"),
    latestUpdate: { summary: text("summary"), details: text("details") },
    nextAction: { owner: "client", text: text("next-action"), dueDate: wibDateOffset(12) },
    contact: { name: text("contact-name"), channel: text("contact-channel") },
    riskNote: hidden.riskNote,
    milestones: [
      { milestoneId: project.milestones.kickoff, publicTitle: text("kickoff-title"), visible: true },
      { milestoneId: project.milestones.launch, publicTitle: text("launch-title"), visible: true },
      { milestoneId: project.milestones.hidden, publicTitle: hidden.title, visible: false },
    ],
    deliverables: [
      { kind: "file", fileRevisionId: files.image.revisionId, title: text("image-title"), altText: text("image-alt") },
      { kind: "file", fileRevisionId: files.pdf.revisionId, title: text("pdf-title"), altText: "" },
      { kind: "link", url, title: text("link-title") },
    ],
  };
}

export type VersionFiles = Pick<PublishedJourney, "image" | "pdf" | "replacement">;

/**
 * Uploads the files of version `label` and attaches the image and PDF as task
 * evidence, which a closed project refuses. The image then gets a newer
 * private revision, so serving the latest one instead of the pinned one shows.
 */
export async function prepareVersionFiles(world: LeakageWorld, project: LeakageProject, label: string): Promise<VersionFiles> {
  const { key, leader, taskId } = project;
  const image = await upload(
    leader,
    privateFileName(world, key, `${label}-image-file-name`, "png"),
    "png",
    publicText(world, key, `${label}.image-bytes`),
  );
  const pdf = await upload(
    leader,
    privateFileName(world, key, `${label}-pdf-file-name`, "pdf"),
    "pdf",
    publicText(world, key, `${label}.pdf-bytes`),
  );
  await addEvidence(leader, taskId, image);
  await addEvidence(leader, taskId, pdf);
  const replacement = await upload(
    leader,
    privateFileName(world, key, `${label}-replacement-file-name`, "png"),
    "png",
    privateText(world, key, `${label}-replacement-file-bytes`),
    image.fileId,
  );
  return { image, pdf, replacement };
}

/**
 * Publishes version `label` with public texts of its own and `files` (new
 * ones by default). The hidden milestone's client title and the change note
 * are private, and so is the risk note unless `riskNote` is `"public"`
 * (a page shows it only at risk or off track).
 */
export async function publishVersion(
  world: LeakageWorld,
  project: LeakageProject,
  label: string,
  options: { riskNote?: "public"; files?: VersionFiles } = {},
): Promise<PublishedJourney> {
  const { key } = project;
  const shown = (field: string) => publicText(world, key, `${label}.${field}`);
  const files = options.files ?? (await prepareVersionFiles(world, project, label));
  await saveDraft(
    project,
    draftOf(
      project,
      shown,
      urlText(world, key, `${label}.link-url`, "public"),
      {
        title: privateText(world, key, "hidden-milestone-client-title"),
        riskNote: options.riskNote === "public" ? shown("risk-note") : privateText(world, key, "unpublished-risk-note"),
      },
      files,
    ),
  );
  const publication = await publishDraft(project, privateText(world, key, `${label}-change-note`));
  const assetId = (kind: string) => {
    const found = publication.deliverables.find((entry) => entry.kind === kind);
    if (found === undefined) throw new Error(`published ${kind} missing`);
    return found.assetId;
  };
  return {
    label,
    publicationId: publication.id,
    pubVersion: publication.pubVersion,
    assets: { image: assetId("image"), pdf: assetId("pdf"), link: assetId("link") },
    ...files,
  };
}

/** Replaces the shared draft with private text in every field, as a leader preparing the next version would. */
export async function saveUnpublishedDraft(world: LeakageWorld, project: LeakageProject, files: PublishedJourney): Promise<void> {
  const { key } = project;
  await saveDraft(
    project,
    draftOf(
      project,
      (field) => privateText(world, key, `next-draft.${field}`),
      urlText(world, key, "next-draft.link-url", "private"),
      { title: privateText(world, key, "hidden-milestone-client-title"), riskNote: privateText(world, key, "unpublished-risk-note") },
      files,
    ),
  );
}

/** Records a private external approval of `published` and its image. */
export async function recordApproval(world: LeakageWorld, project: LeakageProject, published: PublishedJourney): Promise<void> {
  await call(project.leader, "POST", clientPath(project, `/publications/${published.publicationId}/approvals`), {
    expectedVersion: (await readJourney(project)).draftVersion,
    assetId: published.assets.image,
    approverName: privateText(world, project.key, "approver-name"),
    channel: "whatsapp",
    evidenceReference: privateText(world, project.key, "approval-evidence"),
    approvedOn: wibDateOffset(0),
    note: privateText(world, project.key, "approval-note"),
  });
}

export async function withdrawPublication(world: LeakageWorld, project: LeakageProject, published: PublishedJourney): Promise<void> {
  await call(project.leader, "POST", clientPath(project, `/publications/${published.publicationId}/withdraw`), {
    expectedVersion: (await readJourney(project)).draftVersion,
    reason: privateText(world, project.key, `${published.label}-withdrawal-reason`),
  });
}

export async function withdrawAsset(
  world: LeakageWorld,
  project: LeakageProject,
  published: PublishedJourney,
  kind: "image" | "pdf" | "link",
): Promise<void> {
  await call(
    project.leader,
    "POST",
    clientPath(project, `/publications/${published.publicationId}/assets/${published.assets[kind]}/withdraw`),
    {
      expectedVersion: (await readJourney(project)).draftVersion,
      reason: privateText(world, project.key, `${published.label}-${kind}-withdrawal-reason`),
    },
  );
}

/** Creates a share link; its label is private and its token is registered with the world. */
export async function createLink(
  world: LeakageWorld,
  project: Pick<LeakageProject, "leader" | "projectId" | "key">,
  name: string,
  expiryDays?: number,
): Promise<IssuedLink> {
  const { link, token } = await call<CreateShareLinkResponse>(project.leader, "POST", `/projects/${project.projectId}/share-links`, {
    label: privateText(world, project.key, `link-label-${name}`),
    ...(expiryDays === undefined ? {} : { expiryDays }),
  });
  world.tokens.set(`${project.key} token ${name}`, token);
  return { link, token };
}

export async function listLinks(project: Pick<LeakageProject, "leader" | "projectId">): Promise<ShareLinkView[]> {
  return (await call<ShareLinkListResponse>(project.leader, "GET", `/projects/${project.projectId}/share-links`)).items;
}

/** Replaces the live health; the stored reason stays the private health sentinel. */
export async function overrideHealth(world: LeakageWorld, project: LeakageProject, health: "on_track" | "at_risk"): Promise<void> {
  await projectCommand(project, "/health/override", { health, reason: privateText(world, project.key, "health-override-reason") });
}

export async function revokeAllLinks(world: LeakageWorld, project: LeakageProject): Promise<number> {
  const { revokedCount } = await call<RevokeAllShareLinksResponse>(
    project.leader,
    "POST",
    `/projects/${project.projectId}/share-links/revocations`,
    { reason: privateText(world, project.key, "link-revoke-all-reason") },
  );
  return revokedCount;
}

export async function revokeLink(world: LeakageWorld, project: LeakageProject, link: ShareLinkView): Promise<void> {
  await call(project.leader, "POST", `/projects/${project.projectId}/share-links/${link.id}/revoke`, {
    expectedVersion: link.version,
    reason: privateText(world, project.key, "link-revoke-reason"),
  });
}

/** Verifies every milestone and completes the project. */
export async function completeProject(project: LeakageProject): Promise<void> {
  const base = `/projects/${project.projectId}/milestones`;
  const { milestones } = await call<{ milestones: (Item & { status: string })[] }>(project.leader, "GET", base);
  for (const milestone of milestones.filter((row) => row.status === "active")) {
    await call(project.leader, "POST", `${base}/${milestone.id}/verify`, { expectedVersion: milestone.version });
  }
  await projectCommand(project, "/lifecycle", { action: "complete" });
}

export async function archiveProject(
  project: LeakageProject,
  finalHandover?: ArchiveProjectInput["finalHandover"],
): Promise<ArchiveProjectResponse> {
  return projectCommand<ArchiveProjectResponse>(project, "/archive", finalHandover === undefined ? {} : { finalHandover });
}

export async function unarchiveProject(project: LeakageProject): Promise<void> {
  await projectCommand(project, "/unarchive", {});
}
