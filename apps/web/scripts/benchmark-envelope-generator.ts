// Deterministic synthetic validation-envelope dataset (TASK-094, AC-19,
// `B03-L1-09`, DEC-032 (8)). One generator for the full-volume local benchmark
// (`scripts/benchmark-envelope.mjs`, Node through `getPlatformProxy`) and the
// scaled `envelope-smoke` integration test (`workerd`), so this module has no
// imports and only erasable TypeScript (Node strips the types natively).
//
// The rows go through plain multi-row `INSERT`s inside D1 `batch()` calls
// (one SQLite transaction each) with the schema's CHECK and foreign-key
// constraints active; nothing is disabled. Identities: the owner comes from
// `bootstrapOwner` (the caller passes its user id); every other user gets the
// `credential` account row shape that `bootstrapOwner` writes, with a hash
// from `better-auth/crypto` `hashPassword`, so all of them sign in through the
// real `/api/auth/*` handler. Synthetic names and `@example.test` emails only.

/** Row counts that scale the dataset; `ENVELOPE_FULL` is the `docs/spec/12` envelope. */
export interface EnvelopeScale {
  teams: number;
  /** Users including the bootstrapped owner. */
  users: number;
  projects: number;
  /** Every `activeEvery`-th project is `active`. */
  activeProjects: number;
  tasks: number;
  /** Comments plus project updates (`docs/spec/12` "comments/updates"). */
  commentsAndUpdates: number;
  /** Project updates inside `commentsAndUpdates`. */
  updates: number;
  /** File metadata records (`file_object` + its revision + its reservation). */
  files: number;
}

export const ENVELOPE_FULL: EnvelopeScale = {
  teams: 10,
  users: 50,
  projects: 100,
  activeProjects: 25,
  tasks: 10_000,
  commentsAndUpdates: 50_000,
  updates: 5_000,
  files: 5_000,
};

/** Scaled slice for `envelope-smoke` (seconds, same shape and ratios). */
export const ENVELOPE_SMOKE: EnvelopeScale = {
  teams: 4,
  users: 12,
  projects: 12,
  activeProjects: 3,
  tasks: 400,
  commentsAndUpdates: 1_000,
  updates: 100,
  files: 100,
};

/** Fixed seed of the published benchmark. */
export const ENVELOPE_SEED = 20261223;

/** Email domain of every generated user. */
export const ENVELOPE_EMAIL_DOMAIN = "example.test";

export type EnvelopeRole = "owner" | "director" | "cto" | "staff";

export interface EnvelopeUser {
  id: string;
  email: string;
  name: string;
  role: EnvelopeRole;
  teamIds: string[];
}

type Cell = string | number | null;

export interface EnvelopeTable {
  name: string;
  columns: readonly string[];
  rows: Cell[][];
}

export interface EnvelopeDataset {
  /** Insert order (foreign keys first). */
  tables: EnvelopeTable[];
  /** Every user, owner first. */
  users: EnvelopeUser[];
  teamIds: string[];
  /** `COUNT(*)` each table must hold after an insert into a database with only the owner. */
  expectedCounts: Record<string, number>;
}

export interface EnvelopeOptions {
  scale: EnvelopeScale;
  seed: number;
  /** Server clock (epoch ms); dates are placed around its WIB day. */
  nowMs: number;
  /** `user.id` of the owner `bootstrapOwner` created. */
  ownerUserId: string;
  /** `better-auth/crypto` `hashPassword` output shared by every generated account. */
  passwordHash: string;
}

/** Minimal D1 surface the writer needs (Workers `D1Database` and the `getPlatformProxy` binding). */
export interface EnvelopeD1 {
  prepare(sql: string): { bind(...values: Cell[]): unknown };
  batch(statements: unknown[]): Promise<unknown>;
}

/** D1 bound-parameter limit per statement (ADR-0001). */
export const D1_MAX_BOUND_PARAMETERS = 100;
/** Statements per `batch()` (one SQLite transaction). */
const STATEMENTS_PER_BATCH = 50;

const DAY_MS = 86_400_000;
const WIB_OFFSET_MS = 7 * 3_600_000;

/** mulberry32: small deterministic PRNG. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Same rule as `normalizeName` in `@dotteam/shared/contracts/common` (asserted by `envelope-smoke`). */
function normalize(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** DEC-029 UTC text instant `YYYY-MM-DDTHH:MM:SSZ`. */
function instant(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

const WORDS = [
  "alpha", "harbor", "copper", "meadow", "signal", "lantern", "orbit", "granite", "willow", "beacon",
  "falcon", "summit", "delta", "cobalt", "ember", "prairie", "quartz", "river", "saffron", "tundra",
];

export function generateEnvelopeDataset(options: EnvelopeOptions): EnvelopeDataset {
  const { scale, nowMs, ownerUserId, passwordHash } = options;
  const random = createRandom(options.seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const chance = (probability: number) => random() < probability;
  const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));
  const word = () => pick(WORDS);

  // WIB calendar day of `nowMs`, as UTC midnight of that date.
  const todayWibMs = Math.floor((nowMs + WIB_OFFSET_MS) / DAY_MS) * DAY_MS;
  const wibDate = (offsetDays: number) => new Date(todayWibMs + offsetDays * DAY_MS).toISOString().slice(0, 10);
  const ago = (maxDays: number, minDays = 0) => instant(nowMs - between(minDays * 1440, maxDays * 1440) * 60_000);

  const tables = new Map<string, EnvelopeTable>();
  const table = (name: string, columns: readonly string[]) => {
    const created: EnvelopeTable = { name, columns, rows: [] };
    tables.set(name, created);
    return created;
  };

  // Identity and teams.
  const userTable = table("user", ["id", "name", "email", "email_verified", "created_at", "updated_at"]);
  const accountTable = table("account", ["id", "account_id", "provider_id", "user_id", "password"]);
  const memberTable = table("member", ["id", "user_id", "role", "status", "created_at", "updated_at"]);
  const teamTable = table("team", ["id", "name", "name_normalized"]);
  const teamMembershipTable = table("team_membership", ["team_id", "user_id"]);

  const teamIds: string[] = [];
  for (let index = 0; index < scale.teams; index += 1) {
    const id = `envteam_${pad(index, 3)}`;
    const name = `Envelope Team ${pad(index + 1, 2)} ${WORDS[index % WORDS.length]}`;
    teamIds.push(id);
    teamTable.rows.push([id, name, normalize(name)]);
  }

  // Leaders: one Director and one CTO per pair of teams; Staff spread over
  // teams, the first ones in a second team as well.
  const leaderPairs = Math.max(1, Math.ceil(scale.teams / 2));
  const users: EnvelopeUser[] = [
    { id: ownerUserId, email: `owner@${ENVELOPE_EMAIL_DOMAIN}`, name: "Envelope Owner", role: "owner", teamIds: [] },
  ];
  const teamMembers = new Map<string, string[]>(teamIds.map((id) => [id, []]));
  const teamLeaders = new Map<string, string[]>(teamIds.map((id) => [id, []]));
  const addMembership = (teamId: string, userId: string, leader: boolean) => {
    teamMembershipTable.rows.push([teamId, userId]);
    teamMembers.get(teamId)?.push(userId);
    if (leader) teamLeaders.get(teamId)?.push(userId);
  };
  const createdAt = instant(nowMs - 120 * DAY_MS);
  let userIndex = 1;
  const addUser = (role: Exclude<EnvelopeRole, "owner">, userTeams: string[]) => {
    const id = `envuser_${pad(userIndex, 3)}`;
    const name = `Envelope ${role === "cto" ? "CTO" : role[0]?.toUpperCase() + role.slice(1)} ${pad(userIndex, 2)}`;
    const email = `envelope-${role}-${pad(userIndex, 2)}@${ENVELOPE_EMAIL_DOMAIN}`;
    userIndex += 1;
    userTable.rows.push([id, name, email, 1, createdAt, createdAt]);
    accountTable.rows.push([`envaccount_${id}`, id, "credential", id, passwordHash]);
    memberTable.rows.push([`envmember_${id}`, id, role, "active", createdAt, createdAt]);
    for (const teamId of userTeams) addMembership(teamId, id, role !== "staff");
    users.push({ id, email, name, role, teamIds: userTeams });
  };
  for (let pair = 0; pair < leaderPairs && userIndex < scale.users; pair += 1) {
    addUser("director", teamIds.slice(pair * 2, pair * 2 + 2));
  }
  for (let pair = 0; pair < leaderPairs && userIndex < scale.users; pair += 1) {
    addUser("cto", teamIds.slice(pair * 2, pair * 2 + 2));
  }
  for (let staff = 0; userIndex < scale.users; staff += 1) {
    const primary = teamIds[staff % scale.teams] as string;
    const secondary = teamIds[(staff * 3 + 1) % scale.teams] as string;
    addUser("staff", staff < scale.teams && secondary !== primary ? [primary, secondary] : [primary]);
  }

  // Projects: every `activeEvery`-th is active; the rest rotate through
  // draft, draft, on_hold, completed, canceled.
  const projectTable = table("project", [
    "id", "name", "name_normalized", "brief", "owner_user_id", "created_by_user_id", "lifecycle",
    "reporting_mode", "start_date", "target_date", "on_hold_review_date", "created_at", "updated_at",
  ]);
  const projectTeamTable = table("project_team", ["project_id", "team_id"]);
  const lifecycleTable = table("project_lifecycle_event", [
    "id", "project_id", "actor_user_id", "from_lifecycle", "to_lifecycle", "reason", "next_review_date",
    "deliverables_accepted", "created_at",
  ]);

  type Lifecycle = "draft" | "active" | "on_hold" | "completed" | "canceled";
  interface ProjectInfo {
    id: string;
    lifecycle: Lifecycle;
    teamIds: string[];
    members: string[];
    leaders: string[];
    ownerUserId: string;
  }
  const projects: ProjectInfo[] = [];
  const activeEvery = Math.max(1, Math.floor(scale.projects / scale.activeProjects));
  const restCycle: Lifecycle[] = ["draft", "draft", "on_hold", "completed", "canceled"];
  let restIndex = 0;
  let activeCount = 0;
  for (let index = 0; index < scale.projects; index += 1) {
    const id = `envproject_${pad(index, 4)}`;
    let lifecycle: Lifecycle;
    if (index % activeEvery === 0 && activeCount < scale.activeProjects) {
      lifecycle = "active";
      activeCount += 1;
    } else {
      lifecycle = restCycle[restIndex % restCycle.length] as Lifecycle;
      restIndex += 1;
    }
    const primary = teamIds[index % scale.teams] as string;
    const secondary = teamIds[(index + 3) % scale.teams] as string;
    const projectTeams = index % 3 === 0 && secondary !== primary ? [primary, secondary] : [primary];
    const members = [...new Set(projectTeams.flatMap((teamId) => teamMembers.get(teamId) ?? []))];
    const leaders = [...new Set(projectTeams.flatMap((teamId) => teamLeaders.get(teamId) ?? []))];
    const projectOwner = (teamLeaders.get(primary) ?? [])[index % 2] ?? ownerUserId;
    const name = `Envelope Project ${pad(index + 1, 3)} ${word()} ${word()}`;
    const startOffset = -between(30, 90);
    const created = nowMs + (startOffset - 5) * DAY_MS;
    projectTable.rows.push([
      id, name, normalize(name), `Synthetic envelope brief for ${name}.`, projectOwner, ownerUserId, lifecycle,
      index % 7 === 0 ? "retainer" : "finite", wibDate(startOffset), wibDate(startOffset + between(90, 180)),
      lifecycle === "on_hold" ? wibDate(between(1, 14)) : null, instant(created), ago(10),
    ]);
    for (const teamId of projectTeams) projectTeamTable.rows.push([id, teamId]);
    const event = (from: Lifecycle, to: Lifecycle, reason: string | null, review: string | null, at: number) =>
      lifecycleTable.rows.push([
        `envlifecycle_${id}_${to}`, id, projectOwner, from, to, reason, review, to === "completed" ? 1 : 0, instant(at),
      ]);
    if (lifecycle === "canceled") {
      event("draft", "canceled", "Synthetic envelope cancellation.", null, created + DAY_MS);
    } else if (lifecycle !== "draft") {
      event("draft", "active", null, null, created + DAY_MS);
      if (lifecycle === "on_hold") {
        event("active", "on_hold", "Synthetic envelope pause.", wibDate(7), nowMs - 3 * DAY_MS);
      } else if (lifecycle === "completed") {
        event("active", "completed", null, null, nowMs - 2 * DAY_MS);
      }
    }
    projects.push({ id, lifecycle, teamIds: projectTeams, members, leaders, ownerUserId: projectOwner });
  }

  // Milestones and an immutable v1 baseline for every project past draft.
  const milestoneTable = table("milestone", [
    "id", "project_id", "name", "name_normalized", "criteria", "weight", "start_date", "target_date", "status",
    "verified_at", "verified_by_user_id", "created_by_user_id", "created_at", "updated_at",
  ]);
  const baselineTable = table("project_baseline", ["id", "project_id", "baseline_version", "reason", "created_by_user_id", "created_at"]);
  const baselineMilestoneTable = table("project_baseline_milestone", ["project_baseline_id", "milestone_id", "weight"]);
  const projectMilestones = new Map<string, string[]>();
  for (const project of projects) {
    if (project.lifecycle === "draft" || project.lifecycle === "canceled") continue;
    const baselineId = `envbaseline_${project.id}`;
    baselineTable.rows.push([baselineId, project.id, 1, null, project.ownerUserId, ago(60, 40)]);
    const ids: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const id = `envmilestone_${project.id}_${index}`;
      const name = `Milestone ${index + 1} ${word()}`;
      const weight = index + 1;
      const verified = project.lifecycle === "completed" || (project.lifecycle === "active" && index === 0);
      milestoneTable.rows.push([
        id, project.id, name, normalize(name), "Synthetic acceptance criteria.", weight, wibDate(-40 + index * 20),
        wibDate(-20 + index * 20), verified ? "verified" : "active", verified ? ago(20, 1) : null,
        verified ? project.ownerUserId : null, project.ownerUserId, ago(60, 40), ago(20),
      ]);
      baselineMilestoneTable.rows.push([baselineId, id, weight]);
      ids.push(id);
    }
    projectMilestones.set(project.id, ids);
  }

  // Tasks: 60 % in active projects, the rest spread evenly.
  const taskTable = table("task", [
    "id", "project_id", "title", "title_normalized", "description", "status", "priority", "assignee_user_id",
    "reviewer_user_id", "created_by_user_id", "start_date", "due_date", "status_changed_at", "created_at",
    "updated_at",
  ]);
  const activityTable = table("task_activity", ["id", "task_id", "project_id", "actor_user_id", "kind", "created_at"]);
  const milestoneTaskTable = table("milestone_task", ["task_id", "milestone_id", "required"]);
  const dependencyTable = table("task_dependency", [
    "id", "project_id", "predecessor_task_id", "successor_task_id", "created_by_user_id", "created_at",
  ]);
  type TaskStatus = "backlog" | "ready" | "in_progress" | "in_review" | "done" | "canceled";
  interface TaskInfo {
    id: string;
    project: ProjectInfo;
    status: TaskStatus;
    assignee: string | null;
    createdMs: number;
  }
  const statusMix: Record<Lifecycle, [TaskStatus, number][]> = {
    active: [["backlog", 0.15], ["ready", 0.2], ["in_progress", 0.25], ["in_review", 0.1], ["done", 0.25], ["canceled", 0.05]],
    on_hold: [["backlog", 0.3], ["ready", 0.3], ["in_progress", 0.2], ["done", 0.2]],
    draft: [["backlog", 0.7], ["ready", 0.3]],
    completed: [["done", 0.9], ["canceled", 0.1]],
    canceled: [["backlog", 0.5], ["canceled", 0.5]],
  };
  const drawStatus = (lifecycle: Lifecycle): TaskStatus => {
    let roll = random();
    for (const [status, weight] of statusMix[lifecycle]) {
      roll -= weight;
      if (roll < 0) return status;
    }
    return statusMix[lifecycle][0]?.[0] ?? "backlog";
  };
  const activeProjects = projects.filter((project) => project.lifecycle === "active");
  const otherProjects = projects.filter((project) => project.lifecycle !== "active");
  const activeShare = otherProjects.length === 0 ? scale.tasks : Math.round(scale.tasks * 0.6);
  const perProject = new Map<string, number>();
  const spread = (list: ProjectInfo[], total: number) => {
    list.forEach((project, index) => {
      perProject.set(project.id, Math.floor(total / list.length) + (index < total % list.length ? 1 : 0));
    });
  };
  spread(activeProjects, activeShare);
  spread(otherProjects, scale.tasks - activeShare);

  const tasks: TaskInfo[] = [];
  const projectTasks = new Map<string, TaskInfo[]>();
  let taskIndex = 0;
  for (const project of projects) {
    const list: TaskInfo[] = [];
    const count = perProject.get(project.id) ?? 0;
    const milestones = projectMilestones.get(project.id) ?? [];
    for (let index = 0; index < count; index += 1) {
      const id = `envtask_${pad(taskIndex, 6)}`;
      taskIndex += 1;
      const status = drawStatus(project.lifecycle);
      const assignee = status === "backlog" && chance(0.15) ? null : pick(project.members);
      const reviewerCandidates = project.leaders.filter((leader) => leader !== assignee);
      const reviewer = chance(0.5) && reviewerCandidates.length > 0 ? pick(reviewerCandidates) : null;
      const creator = pick(project.leaders.length > 0 ? project.leaders : [project.ownerUserId]);
      const createdMs = nowMs - between(2 * 1440, 90 * 1440) * 60_000;
      const dueOffset = between(-20, 40);
      const title = `Envelope task ${pad(taskIndex, 5)} ${word()} ${word()}`;
      taskTable.rows.push([
        id, project.id, title, normalize(title), "Synthetic task description.", status, between(0, 3), assignee, reviewer,
        creator, wibDate(dueOffset - between(1, 10)), wibDate(dueOffset), instant(createdMs + DAY_MS),
        instant(createdMs), instant(createdMs + DAY_MS),
      ]);
      activityTable.rows.push([`envactivity_${id}`, id, project.id, creator, "created", instant(createdMs)]);
      if (milestones.length > 0 && index % 6 === 0) {
        milestoneTaskTable.rows.push([id, milestones[index % milestones.length] as string, 1]);
      }
      const info: TaskInfo = { id, project, status, assignee, createdMs };
      list.push(info);
      tasks.push(info);
    }
    // Finish-to-start chains inside the project (lower index first, so acyclic).
    if (project.lifecycle === "active" || project.lifecycle === "on_hold") {
      for (let index = 1; index < list.length; index += 6) {
        const predecessor = list[index - 1] as TaskInfo;
        const successor = list[index] as TaskInfo;
        dependencyTable.rows.push([
          `envdependency_${successor.id}`, project.id, predecessor.id, successor.id, project.ownerUserId,
          instant(successor.createdMs + DAY_MS),
        ]);
      }
    }
    projectTasks.set(project.id, list);
  }

  // File metadata: reservation, object and first revision per file; a share
  // of revisions is task evidence. Plus a few stale `uploading` reservations
  // for the orphan cleanup job.
  const reservationTable = table("upload_reservation", [
    "id", "kind", "file_object_id", "object_key", "original_filename", "declared_byte_size", "status",
    "reserved_by_user_id", "created_at", "updated_at",
  ]);
  const fileObjectTable = table("file_object", ["id", "created_by_user_id", "created_at"]);
  const fileRevisionTable = table("file_revision", [
    "id", "file_object_id", "revision_number", "object_key", "original_filename", "content_type", "byte_size",
    "sha256", "created_by_user_id", "created_at",
  ]);
  const evidenceTable = table("task_evidence", [
    "id", "task_id", "kind", "file_revision_id", "url", "label", "added_by_user_id", "created_at", "updated_at",
  ]);
  const evidenceTasks = tasks.filter((task) => task.assignee !== null && task.status !== "backlog");
  const hex = () => {
    let text = "";
    for (let index = 0; index < 8; index += 1) text += Math.floor(random() * 4_294_967_296).toString(16).padStart(8, "0");
    return text;
  };
  for (let index = 0; index < scale.files; index += 1) {
    const fileId = `envfile_${pad(index, 5)}`;
    const revisionId = `envrevision_${pad(index, 5)}`;
    const task = evidenceTasks[index % evidenceTasks.length];
    const uploader = task?.assignee ?? ownerUserId;
    const objectKey = `files/${fileId}/${revisionId}`;
    const pdf = index % 3 !== 0;
    const filename = `envelope-${pad(index, 5)}.${pdf ? "pdf" : "png"}`;
    const size = between(1_000, 5_000_000);
    const at = ago(80, 1);
    reservationTable.rows.push([revisionId, "create", fileId, objectKey, filename, size, "attached", uploader, at, at]);
    fileObjectTable.rows.push([fileId, uploader, at]);
    fileRevisionTable.rows.push([
      revisionId, fileId, 1, objectKey, filename, pdf ? "application/pdf" : "image/png", size, hex(), uploader, at,
    ]);
    if (task && index % 5 < 3) {
      evidenceTable.rows.push([`envevidence_${revisionId}`, task.id, "file_revision", revisionId, null, filename, uploader, at, at]);
    }
  }
  const orphanCount = Math.max(1, Math.floor(scale.files / 100));
  for (let index = 0; index < orphanCount; index += 1) {
    const id = `envorphan_${pad(index, 4)}`;
    const at = instant(nowMs - (2 * DAY_MS + index * 60_000));
    reservationTable.rows.push([
      id, "create", `envorphanfile_${pad(index, 4)}`, `files/orphan/${id}`, `orphan-${index}.pdf`, 1_000, "uploading",
      ownerUserId, at, at,
    ]);
  }
  for (let index = 0; index < Math.floor(evidenceTasks.length / 10); index += 1) {
    const task = evidenceTasks[(index * 7) % evidenceTasks.length] as TaskInfo;
    const at = instant(task.createdMs + 2 * DAY_MS);
    evidenceTable.rows.push([
      `envurl_${pad(index, 5)}`, task.id, "external_url", null, `https://docs.example.test/envelope/${index}`,
      "Synthetic link", task.assignee as string, at, at,
    ]);
  }

  // Blockers on open work of active and on-hold projects.
  const blockerTable = table("blocker", [
    "id", "task_id", "project_id", "raised_by_user_id", "owner_user_id", "impact", "next_action", "follow_up_date",
    "required", "critical", "status", "resolution_reason", "resolved_by_user_id", "resolved_at", "created_at",
    "updated_at",
  ]);
  const openTasks = tasks.filter(
    (task) =>
      (task.project.lifecycle === "active" || task.project.lifecycle === "on_hold") &&
      (task.status === "ready" || task.status === "in_progress" || task.status === "in_review"),
  );
  const blockerCount = Math.floor(scale.tasks * 0.06);
  for (let index = 0; index < blockerCount && openTasks.length > 0; index += 1) {
    const task = openTasks[(index * 13) % openTasks.length] as TaskInfo;
    const roll = random();
    const status = roll < 0.6 ? "open" : roll < 0.8 ? "mitigating" : "resolved";
    const required = chance(0.4) ? 1 : 0;
    const raiser = task.assignee ?? task.project.ownerUserId;
    const at = instant(task.createdMs + DAY_MS);
    const resolvedAt = instant(task.createdMs + 3 * DAY_MS);
    blockerTable.rows.push([
      `envblocker_${pad(index, 5)}`, task.id, task.project.id, raiser, pick(task.project.leaders.length > 0 ? task.project.leaders : [raiser]),
      "Synthetic impact on delivery.", "Synthetic next action.", wibDate(between(-3, 10)), required,
      required === 1 && chance(0.3) ? 1 : 0, status, status === "resolved" ? "Synthetic resolution." : null,
      status === "resolved" ? raiser : null, status === "resolved" ? resolvedAt : null, at,
      status === "resolved" ? resolvedAt : at,
    ]);
  }

  // Project updates (posted and draft) and comments: `commentsAndUpdates` rows.
  const updateTable = table("project_update", [
    "id", "project_id", "author_user_id", "status", "period_start", "period_end", "summary", "summary_normalized",
    "active_work", "next_steps", "posted_at", "created_at", "updated_at",
  ]);
  const reportingProjects = projects.filter((project) => project.lifecycle !== "draft");
  const postedUpdates: { id: string; project: ProjectInfo; postedMs: number }[] = [];
  for (let index = 0; index < scale.updates; index += 1) {
    const project = reportingProjects[index % reportingProjects.length] as ProjectInfo;
    const author = pick(project.leaders.length > 0 ? project.leaders : [project.ownerUserId]);
    const weeksBack = Math.floor(index / reportingProjects.length) % 52;
    const posted = !(weeksBack === 0 && chance(0.5));
    const periodEnd = -weeksBack * 7 - 1;
    const summary = `Envelope update ${pad(index + 1, 5)} ${word()} progress and ${word()} risks`;
    const postedMs = todayWibMs + (periodEnd + 1) * DAY_MS - WIB_OFFSET_MS + 3 * 3_600_000;
    const at = instant(Math.min(postedMs, nowMs - 60_000));
    const id = `envupdate_${pad(index, 5)}`;
    updateTable.rows.push([
      id, project.id, author, posted ? "posted" : "draft", wibDate(periodEnd - 6), wibDate(periodEnd), summary,
      normalize(summary), "Synthetic active work.", "Synthetic next steps.", posted ? at : null, at, at,
    ]);
    if (posted) postedUpdates.push({ id, project, postedMs: Math.min(postedMs, nowMs - 60_000) });
  }

  const commentTable = table("comment", [
    "id", "project_id", "task_id", "project_update_id", "reply_to_comment_id", "author_user_id", "body",
    "created_at", "updated_at",
  ]);
  const assignmentTable = table("comment_assignment", [
    "id", "comment_id", "project_id", "assignee_user_id", "assigned_by_user_id", "status", "acknowledged_at",
    "resolved_at", "resolved_by_user_id", "created_at", "updated_at",
  ]);
  const commentCount = scale.commentsAndUpdates - scale.updates;
  const commentTasks = tasks.filter((task) => task.project.lifecycle !== "draft");
  const lastTopLevel = new Map<string, { id: string; author: string; project: ProjectInfo }>();
  const mentionable: { id: string; author: string; project: ProjectInfo }[] = [];
  for (let index = 0; index < commentCount; index += 1) {
    const id = `envcomment_${pad(index, 6)}`;
    const onTask = index % 5 !== 4 || postedUpdates.length === 0;
    const parent = onTask
      ? (() => {
          const task = commentTasks[(index * 7919) % commentTasks.length] as TaskInfo;
          return { key: task.id, project: task.project, startMs: task.createdMs, taskId: task.id, updateId: null };
        })()
      : (() => {
          const update = postedUpdates[(index * 104_729) % postedUpdates.length] as (typeof postedUpdates)[number];
          return { key: update.id, project: update.project, startMs: update.postedMs, taskId: null, updateId: update.id };
        })();
    const author = pick(parent.project.members.length > 0 ? parent.project.members : [parent.project.ownerUserId]);
    const previous = lastTopLevel.get(parent.key);
    const reply = previous !== undefined && chance(0.1) ? previous.id : null;
    const atMs = Math.min(nowMs - 60_000, parent.startMs + between(1, 30 * 1440) * 60_000);
    const at = instant(atMs);
    commentTable.rows.push([
      id, parent.project.id, parent.taskId, parent.updateId, reply, author,
      `Synthetic envelope comment ${index + 1} about ${word()}.`, at, at,
    ]);
    if (reply === null) {
      const entry = { id, author, project: parent.project };
      lastTopLevel.set(parent.key, entry);
      if (index % 150 === 0) mentionable.push(entry);
    }
  }
  for (const [index, comment] of mentionable.entries()) {
    const assignee = comment.project.members.find((memberId) => memberId !== comment.author);
    if (assignee === undefined) continue;
    const status = index % 3 === 0 ? "open" : index % 3 === 1 ? "acknowledged" : "resolved";
    const at = ago(20, 1);
    assignmentTable.rows.push([
      `envassignment_${comment.id}`, comment.id, comment.project.id, assignee, comment.author, status,
      status === "open" ? null : at, status === "resolved" ? at : null, status === "resolved" ? assignee : null, at, at,
    ]);
  }

  // Handovers between the two teams of shared projects; some offered more than
  // 24 working hours ago and not yet escalated (escalation job input).
  const handoverTable = table("handover", [
    "id", "project_id", "title", "title_normalized", "sending_team_id", "receiving_team_id", "custody_team_id",
    "deliverables", "acceptance_criteria", "pending_items", "status", "created_by_user_id", "offered_at",
    "acknowledged_at", "created_at", "updated_at",
  ]);
  const handoverEventTable = table("handover_event", ["id", "handover_id", "kind", "actor_user_id", "reason", "created_at"]);
  const handoverTaskTable = table("handover_task", ["handover_id", "task_id"]);
  const sharedProjects = projects.filter(
    (project) => project.teamIds.length === 2 && (project.lifecycle === "active" || project.lifecycle === "on_hold"),
  );
  const handoverStatuses = ["draft", "offered", "offered", "changes_requested", "acknowledged", "closed", "canceled", "draft"] as const;
  const handoverCount = Math.floor(scale.tasks / 50);
  interface HandoverInfo { id: string; status: string; receivingTeamId: string; project: ProjectInfo }
  const handovers: HandoverInfo[] = [];
  for (let index = 0; index < handoverCount && sharedProjects.length > 0; index += 1) {
    const project = sharedProjects[index % sharedProjects.length] as ProjectInfo;
    const [teamA, teamB] = project.teamIds as [string, string];
    const [sending, receiving] = index % 2 === 0 ? [teamA, teamB] : [teamB, teamA];
    const status = handoverStatuses[index % handoverStatuses.length] as (typeof handoverStatuses)[number];
    const creator = (teamLeaders.get(sending) ?? [])[0] ?? project.ownerUserId;
    const id = `envhandover_${pad(index, 4)}`;
    const createdMs = nowMs - between(6, 20) * DAY_MS;
    // Every second `offered` handover is older than 24 working hours.
    const offeredMs = status === "offered" && index % 4 === 1 ? nowMs - 6 * DAY_MS : nowMs - between(1, 300) * 60_000;
    const hasOffer = status !== "draft" && status !== "canceled";
    const acknowledged = status === "acknowledged" || status === "closed";
    const title = `Envelope handover ${pad(index + 1, 4)} ${word()}`;
    handoverTable.rows.push([
      id, project.id, title, normalize(title), sending, receiving, acknowledged ? receiving : sending,
      "Synthetic deliverables.", "Synthetic acceptance criteria.", "Synthetic pending items.", status, creator,
      hasOffer ? instant(offeredMs) : null, acknowledged ? instant(offeredMs + 3_600_000) : null, instant(createdMs),
      instant(hasOffer ? offeredMs : createdMs),
    ]);
    handoverEventTable.rows.push([`envhevent_${id}_created`, id, "created", creator, null, instant(createdMs)]);
    if (hasOffer) handoverEventTable.rows.push([`envhevent_${id}_offered`, id, "offered", creator, null, instant(offeredMs)]);
    if (status === "changes_requested") {
      handoverEventTable.rows.push([
        `envhevent_${id}_changes`, id, "changes_requested", (teamLeaders.get(receiving) ?? [creator])[0] ?? creator,
        "Synthetic change request.", instant(offeredMs + 60_000),
      ]);
    }
    const list = projectTasks.get(project.id) ?? [];
    for (const task of [list[index % Math.max(1, list.length)], list[(index + 1) % Math.max(1, list.length)]]) {
      if (task && !handoverTaskTable.rows.some((row) => row[0] === id && row[1] === task.id)) {
        handoverTaskTable.rows.push([id, task.id]);
      }
    }
    handovers.push({ id, status, receivingTeamId: receiving, project });
  }

  // Inbox: assignment, mention-style and handover notifications.
  const notificationTable = table("notification", [
    "id", "recipient_user_id", "kind", "action_required", "project_id", "task_id", "comment_id", "handover_id",
    "actor_user_id", "dedup_key", "read_at", "created_at",
  ]);
  const seenDedup = new Set<string>();
  const notify = (
    recipient: string, kind: string, actionRequired: number, projectId: string, refs: { taskId?: string; commentId?: string; handoverId?: string },
    actor: string | null, atMs: number,
  ) => {
    if (actor !== null && actor === recipient) return;
    const dedup = `${kind}:${refs.taskId ?? refs.commentId ?? refs.handoverId}`;
    if (seenDedup.has(`${recipient}|${dedup}`)) return;
    seenDedup.add(`${recipient}|${dedup}`);
    notificationTable.rows.push([
      `envnotification_${pad(notificationTable.rows.length, 6)}`, recipient, kind, actionRequired, projectId,
      refs.taskId ?? null, refs.commentId ?? null, refs.handoverId ?? null, actor, dedup,
      chance(0.6) ? instant(Math.min(nowMs - 60_000, atMs + 3_600_000)) : null, instant(atMs),
    ]);
  };
  for (const task of tasks) {
    if (task.assignee === null || task.status === "done" || task.status === "canceled") continue;
    if (task.project.lifecycle !== "active" && task.project.lifecycle !== "on_hold") continue;
    notify(task.assignee, "task_assigned", 1, task.project.id, { taskId: task.id }, task.project.ownerUserId, task.createdMs);
  }
  for (const comment of mentionable) {
    for (const recipient of comment.project.members.slice(0, 3)) {
      notify(recipient, "mentioned", 0, comment.project.id, { commentId: comment.id }, comment.author, nowMs - between(1, 20) * DAY_MS);
    }
  }
  for (const handover of handovers) {
    if (handover.status !== "offered") continue;
    for (const leader of teamLeaders.get(handover.receivingTeamId) ?? []) {
      notify(leader, "handover_offered", 1, handover.project.id, { handoverId: handover.id }, handover.project.ownerUserId, nowMs - DAY_MS);
    }
  }

  // Daily check-ins of the last ten WIB workdays (today excluded).
  const checkinTable = table("daily_checkin", ["id", "user_id", "wib_date", "note", "created_at", "updated_at"]);
  const checkinTaskTable = table("daily_checkin_task", ["daily_checkin_id", "task_id", "to_status"]);
  const tasksByAssignee = new Map<string, TaskInfo[]>();
  for (const task of tasks) {
    if (task.assignee !== null && task.status === "in_progress") {
      const list = tasksByAssignee.get(task.assignee) ?? [];
      list.push(task);
      tasksByAssignee.set(task.assignee, list);
    }
  }
  const workdays: number[] = [];
  for (let offset = -1; workdays.length < 10; offset -= 1) {
    const weekday = new Date(todayWibMs + offset * DAY_MS).getUTCDay();
    if (weekday !== 0 && weekday !== 6) workdays.push(offset);
  }
  for (const user of users.slice(1)) {
    for (const offset of workdays) {
      if (!chance(0.75)) continue;
      const id = `envcheckin_${user.id}_${wibDate(offset)}`;
      const at = instant(todayWibMs + offset * DAY_MS - WIB_OFFSET_MS + 10 * 3_600_000);
      checkinTable.rows.push([id, user.id, wibDate(offset), "Synthetic check-in note.", at, at]);
      const mine = tasksByAssignee.get(user.id) ?? [];
      if (mine.length > 0) checkinTaskTable.rows.push([id, (mine[Math.abs(offset) % mine.length] as TaskInfo).id, "in_progress"]);
    }
  }

  // Expired sessions for the retention job (no token is ever usable).
  const sessionTable = table("session", ["id", "expires_at", "token", "created_at", "updated_at", "user_id"]);
  for (const [index, user] of users.slice(1).entries()) {
    const at = instant(nowMs - 40 * DAY_MS);
    sessionTable.rows.push([`envsession_${pad(index, 3)}`, instant(nowMs - 33 * DAY_MS), `envelope-expired-${hex()}`, at, at, user.id]);
  }

  const ordered = [
    "user", "account", "member", "team", "team_membership", "project", "project_team", "project_lifecycle_event",
    "milestone", "project_baseline", "project_baseline_milestone", "task", "task_activity", "milestone_task",
    "task_dependency", "upload_reservation", "file_object", "file_revision", "task_evidence", "blocker",
    "project_update", "comment", "comment_assignment", "handover", "handover_event", "handover_task", "notification",
    "daily_checkin", "daily_checkin_task", "session",
  ].map((name) => tables.get(name) as EnvelopeTable);

  // The owner already holds one user, account and member row.
  const ownerRows: Record<string, number> = { user: 1, account: 1, member: 1 };
  const expectedCounts: Record<string, number> = {};
  for (const entry of ordered) expectedCounts[entry.name] = entry.rows.length + (ownerRows[entry.name] ?? 0);
  return { tables: ordered, users, teamIds, expectedCounts };
}

/** Multi-row `INSERT`s of at most `D1_MAX_BOUND_PARAMETERS` bound values each. */
export function envelopeInsertStatements(dataset: EnvelopeDataset): { sql: string; values: Cell[] }[] {
  const statements: { sql: string; values: Cell[] }[] = [];
  for (const entry of dataset.tables) {
    const rowsPerStatement = Math.max(1, Math.floor(D1_MAX_BOUND_PARAMETERS / entry.columns.length));
    const columnList = entry.columns.map((column) => `"${column}"`).join(", ");
    const tuple = `(${entry.columns.map(() => "?").join(", ")})`;
    for (let start = 0; start < entry.rows.length; start += rowsPerStatement) {
      const chunk = entry.rows.slice(start, start + rowsPerStatement);
      statements.push({
        sql: `INSERT INTO "${entry.name}" (${columnList}) VALUES ${chunk.map(() => tuple).join(", ")}`,
        values: chunk.flat(),
      });
    }
  }
  return statements;
}

/** Writes the dataset in `batch()` transactions; constraints stay enforced. Returns the statement count. */
export async function insertEnvelopeDataset(d1: EnvelopeD1, dataset: EnvelopeDataset): Promise<number> {
  const statements = envelopeInsertStatements(dataset);
  for (let start = 0; start < statements.length; start += STATEMENTS_PER_BATCH) {
    const chunk = statements.slice(start, start + STATEMENTS_PER_BATCH);
    await d1.batch(chunk.map((statement) => d1.prepare(statement.sql).bind(...statement.values)));
  }
  return statements.length;
}

/** `SELECT COUNT(*)` per table of the dataset in one query. */
export function envelopeCountSql(dataset: EnvelopeDataset): string {
  return `SELECT ${dataset.tables
    .map((entry) => `(SELECT COUNT(*) FROM "${entry.name}") AS "${entry.name}"`)
    .join(", ")}`;
}
