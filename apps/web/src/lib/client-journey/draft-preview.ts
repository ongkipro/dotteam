import type { ClientPreviewResponse, ClientSnapshot } from "@dotteam/shared/contracts/client-journey";
import { NOT_FOUND } from "../projects/plan-command";
import { loadLeaderAccess, type ClientJourneyFailure } from "./publication-access";
import { renderClientJourneyDocument } from "./render";
import { buildClientSnapshot, type ClientSnapshotAsset } from "./snapshot-build";
import { encodeSourceSignature, loadClientSnapshotSources } from "./snapshot-sources";

// `GET /api/v1/projects/:projectId/client/preview` (TASK-100, `B04-L1-05`):
// the preview-mode document of the snapshot the stored draft would publish
// now, with the draft version and source signature a publish must send back.
// A draft that cannot be published answers the same 422 a publish would.

/** Preview-mode HTML of a snapshot; images load from the session-gated pinned-revision route. */
export function renderClientPreview(
  snapshot: ClientSnapshot,
  assets: readonly ClientSnapshotAsset[],
  options: { now: number; cadenceDays: number },
): string {
  const byPublicId = new Map(assets.map((asset) => [asset.publicId, asset]));
  return renderClientJourneyDocument(snapshot, {
    mode: "preview",
    now: options.now,
    cadenceDays: options.cadenceDays,
    assetUrl: (assetId) => {
      const asset = byPublicId.get(assetId);
      if (asset === undefined || asset.fileId === null || asset.fileRevisionId === null) {
        throw new Error("preview media without a pinned file revision");
      }
      return `/files/${encodeURIComponent(asset.fileId)}/revisions/${encodeURIComponent(asset.fileRevisionId)}`;
    },
  });
}

export async function previewClientJourney(
  d1: D1Database,
  request: { actorId: string; projectId: string; now?: number },
): Promise<ClientPreviewResponse | ClientJourneyFailure> {
  const now = request.now ?? Date.now();
  const leader = await loadLeaderAccess(d1, request.actorId, request.projectId);
  if (!leader.ok) {
    return leader.failure;
  }
  const sources = await loadClientSnapshotSources(d1, leader.scope, leader.access.projectId, now);
  if (sources === null) {
    return NOT_FOUND;
  }
  const built = await buildClientSnapshot(sources, now);
  if (!built.ok) {
    return built.failure;
  }
  if (sources.access.journey === null) {
    throw new Error("client snapshot built without a journey");
  }
  return {
    ok: true,
    html: renderClientPreview(built.snapshot, built.assets, { now, cadenceDays: sources.access.publicationCadenceDays }),
    draftVersion: sources.access.journey.version,
    sourceSignature: encodeSourceSignature(sources.signature, built.contentHash),
    contentHash: built.contentHash,
  };
}
