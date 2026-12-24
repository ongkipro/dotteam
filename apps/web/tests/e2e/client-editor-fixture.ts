import { deflateSync } from "node:zlib";
import type { ClientJourneyResponse, SaveClientDraftInput } from "@dotteam/shared/contracts/client-journey";
import type { MilestoneListResponse } from "@dotteam/shared/contracts/milestones";
import { expect, type APIRequestContext } from "@playwright/test";
import { createInvitedMember, OWNER_PERSONA, openPersonaApi, type Persona } from "./helpers/session-personas";
import { addTeamMember, commandHeaders, createTeam, directoryRow, shortId } from "./member-admin-fixture";
import { addDays, transitionTask, wibToday } from "./task-detail-fixture";

// TASK-103 `client-editor-*` fixture: a fresh team with one Director and one
// Staff, and projects created through the Worker API for this file only. The
// `finite` project has a two-milestone baseline and one task with an image and
// a PDF as evidence, `strategic` needs owner approval, `retainer` has a period
// KPI without an actual.

export type Journey = ClientJourneyResponse["journey"];

export interface ClientEditorFixture {
  director: Persona;
  directorId: string;
  staff: Persona;
  finite: { id: string; name: string; imageRevisionId: string; pdfRevisionId: string };
  strategic: { id: string; name: string };
  retainer: { id: string; name: string };
}

export function projectApi(projectId: string, suffix = ""): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}${suffix}`;
}

export async function send<T>(
  api: APIRequestContext,
  method: "post" | "put",
  path: string,
  data: unknown,
  status = 200,
): Promise<T> {
  const response = await api[method](path, { headers: commandHeaders(), data });
  expect(response.status(), `${method} ${path}: ${await response.text()}`).toBe(status);
  return (await response.json()) as T;
}

export async function withApi<T>(persona: Persona, run: (api: APIRequestContext) => Promise<T>): Promise<T> {
  const api = await openPersonaApi(persona);
  try {
    return await run(api);
  } finally {
    await api.dispose();
  }
}

export async function readJourney(api: APIRequestContext, projectId: string): Promise<Journey> {
  const response = await api.get(projectApi(projectId, "/client"));
  expect(response.status(), "client journey").toBe(200);
  return ((await response.json()) as ClientJourneyResponse).journey;
}

export async function readPlan(api: APIRequestContext, projectId: string): Promise<MilestoneListResponse> {
  const response = await api.get(projectApi(projectId, "/milestones"));
  expect(response.status(), "milestones").toBe(200);
  return (await response.json()) as MilestoneListResponse;
}

/** Saves the draft another reader would save, on top of the current one. */
export async function saveDraftElsewhere(
  api: APIRequestContext,
  projectId: string,
  patch: Partial<SaveClientDraftInput["draft"]>,
): Promise<void> {
  const journey = await readJourney(api, projectId);
  await send(api, "put", projectApi(projectId, "/client/draft"), {
    draft: { ...journey.draft, ...patch },
    expectedVersion: journey.draftVersion,
  });
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return chunk;
}

/** A decodable 48 x 36 synthetic image: indigo with a white band. */
function syntheticPng(): Buffer {
  const [width, height] = [48, 36];
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: height }, (_, y) =>
    Buffer.from([0, ...Array.from({ length: width }, () => (y > 14 && y < 21 ? [255, 255, 255] : [79, 70, 229])).flat()]),
  );
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function addFileEvidence(api: APIRequestContext, taskId: string, filename: string, body: Buffer): Promise<string> {
  const upload = await api.post(`/api/v1/files?filename=${encodeURIComponent(filename)}`, {
    headers: { ...commandHeaders(), "Content-Type": "application/octet-stream" },
    data: body,
  });
  expect(upload.status(), `upload: ${await upload.text()}`).toBe(201);
  const { revision } = (await upload.json()) as { revision: { id: string } };
  await send(api, "post", `/api/v1/tasks/${encodeURIComponent(taskId)}/evidence`, { kind: "file_revision", fileRevisionId: revision.id }, 201);
  return revision.id;
}

export async function createClientEditorFixture(): Promise<ClientEditorFixture> {
  const suffix = shortId();
  const director = await createInvitedMember("director");
  const staff = await createInvitedMember("staff");
  return withApi(OWNER_PERSONA, async (owner) => {
    let team = await createTeam(owner, `Client Editor ${suffix}`);
    const directorId = (await directoryRow(owner, director.email)).id;
    team = await addTeamMember(owner, team, directorId);
    const staffId = (await directoryRow(owner, staff.email)).id;
    team = await addTeamMember(owner, team, staffId);
    const create = async (name: string, extra: Record<string, unknown> = {}) =>
      (
        await send<{ project: { id: string; name: string; version: number } }>(
          owner,
          "post",
          "/api/v1/projects",
          {
            name: `${name} ${suffix}`,
            brief: "Synthetic TASK-103 fixture project.",
            teamIds: [team.id],
            ownerUserId: directorId,
            ...extra,
          },
          201,
        )
      ).project;
    const finite = await create("Client Editor Site");
    const strategic = await create("Client Editor Strategic", { requiresOwnerApproval: true });
    const retainer = await create("Client Editor Retainer", { reportingMode: "retainer" });
    const today = wibToday();
    const milestone = (name: string, weight: number, days: number) => ({ name, criteria: "", weight, targetDate: addDays(today, days) });
    await send(
      owner,
      "post",
      projectApi(finite.id, "/baselines"),
      { expectedVersion: finite.version, addMilestones: [milestone("Design sign-off", 1, 20), milestone("Site build", 3, 40)] },
      201,
    );
    await send(
      owner,
      "post",
      projectApi(retainer.id, "/period-kpis"),
      { name: "Qualified leads", periodStart: today, periodEnd: addDays(today, 29), target: 40, unit: "leads" },
      201,
    );
    const files = await withApi(director, async (api) => {
      const { task } = await send<{ task: { id: string } }>(
        api,
        "post",
        projectApi(finite.id, "/tasks"),
        { title: "Home page design", description: "Synthetic.", priority: 1, assigneeUserId: directorId },
        201,
      );
      await transitionTask(api, task.id, "ready");
      await transitionTask(api, task.id, "in_progress");
      return {
        imageRevisionId: await addFileEvidence(api, task.id, `home-design-${suffix}.png`, syntheticPng()),
        pdfRevisionId: await addFileEvidence(api, task.id, `brand-guide-${suffix}.pdf`, Buffer.from("%PDF-1.4\n%synthetic\n%%EOF\n")),
      };
    });
    return { director, directorId, staff, finite: { ...finite, ...files }, strategic, retainer };
  });
}

/** Verifies the first active milestone: a source of the published page changes, the draft does not. */
export async function verifyNextMilestone(api: APIRequestContext, projectId: string): Promise<void> {
  const milestone = (await readPlan(api, projectId)).milestones.find((entry) => entry.status === "active");
  expect(milestone, "an active milestone").toBeDefined();
  await send(api, "post", projectApi(projectId, `/milestones/${milestone?.id}/verify`), { expectedVersion: milestone?.version });
}
