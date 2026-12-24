import { crc32, deflateSync } from "node:zlib";
import { emptyClientJourneyDraft } from "@dotteam/shared/contracts/client-journey";
import {
  addDeliverableFiles,
  createActiveProject,
  createBaselineWithWork,
  createPublicJourneyCast,
  createShareLink,
  imageDeliverable,
  pdfDeliverable,
  publishDraft,
  SYNTHETIC_PDF,
} from "./public-journey-fixture";
import { addDays, wibToday } from "./task-detail-fixture";

// TASK-108 `client-journey-network-*` fixture: one finite project published
// twice and shared through the Worker API, with two photo-weight images.
// `scripts/benchmark-client-journey.mjs` runs it too, on the full synthetic
// volume. Each `paths` entry holds a share token: never print one.

export const READER_HEADLINE = "Storefront relaunch for Northwind Tea";

const IMAGE_SIZE = { width: 800, height: 600 } as const;

export interface ReaderJourney {
  /** One `/p/<token>` path per link: secrets. */
  readonly paths: readonly string[];
  /** The two image deliverables, with the exact bytes the public route must answer. */
  readonly media: readonly { readonly assetId: string; readonly bytes: Buffer }[];
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
}

/** A deterministic 8-bit grayscale noise PNG: it does not compress, so it weighs about 480 kB like a photo. */
export function photoWeightPng(seed: number): Buffer {
  const { width, height } = IMAGE_SIZE;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const rows = Buffer.alloc((width + 1) * height);
  let state = seed >>> 0;
  for (let index = 0; index < rows.length; index += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    // Byte 0 of a row is its filter type.
    rows[index] = index % (width + 1) === 0 ? 0 : state >>> 24;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Publishes the reader journey through the API and opens `linkCount` share links to it. */
export async function publishReaderJourney(linkCount: number): Promise<ReaderJourney> {
  const cast = await createPublicJourneyCast();
  try {
    const today = wibToday();
    const projectId = await createActiveProject(cast, { startInDays: -60, targetInDays: 45 });
    const milestoneIds = await createBaselineWithWork(cast, projectId, [
      { weight: 30, inDays: 2, work: "verified" },
      { weight: 30, inDays: 20, work: "started" },
      { weight: 25, inDays: 35, work: "none" },
      { weight: 15, inDays: 45, work: "none" },
    ]);
    const images = [photoWeightPng(1), photoWeightPng(2)] as const;
    const [homepage, checkout, plan] = await addDeliverableFiles(cast, projectId, [
      { extension: "png", bytes: images[0] },
      { extension: "png", bytes: images[1] },
      { extension: "pdf", bytes: SYNTHETIC_PDF },
    ]);
    const milestoneTitles = ["Discovery and content plan", "Visual design", "Storefront build", "Launch and handover"];
    const draft = {
      ...emptyClientJourneyDraft(),
      headline: READER_HEADLINE,
      objective: "Launch a faster storefront with a simpler checkout before the next seasonal campaign.",
      latestUpdate: { summary: "The content plan is agreed. Visual design started this week.", details: "" },
      nextAction: { owner: "client" as const, text: "Confirm the final product photos.", dueDate: addDays(today, 10) },
      contact: { name: "Rina, project lead", channel: "WhatsApp group: Northwind relaunch" },
      milestones: milestoneIds.map((milestoneId, index) => ({ milestoneId, publicTitle: milestoneTitles[index]!, visible: true })),
      deliverables: [
        imageDeliverable(homepage!, "Homepage photo", "Homepage product photo"),
        imageDeliverable(checkout!, "Checkout photo", "Checkout page photo"),
        pdfDeliverable(plan!, "Content plan"),
        { kind: "link" as const, url: "https://staging.example.com/northwind/storefront", title: "Staging preview" },
      ],
    };
    // A first version gives the served one a release log entry.
    await publishDraft(cast.director, projectId, { ...draft, headline: "Northwind Tea: first plan" });
    const publication = await publishDraft(cast.director, projectId, draft);
    const paths: string[] = [];
    for (let index = 0; index < linkCount; index += 1) {
      paths.push((await createShareLink(cast.director, projectId)).path);
    }
    const media = ["Homepage photo", "Checkout photo"].map((title, index) => ({
      assetId: publication.deliverables.find((deliverable) => deliverable.title === title)!.assetId,
      bytes: images[index]!,
    }));
    return { paths, media };
  } finally {
    await cast.dispose();
  }
}
