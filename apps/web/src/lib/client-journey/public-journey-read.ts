import { epochMsToInstant } from "@dotteam/shared";
import { clientSnapshotSchema, type ClientSnapshot } from "@dotteam/shared/contracts/client-journey";
import type { FileContentType } from "../../db/files-schema";
import { hashShareLinkToken } from "./share-link-token";

// D1 reads of the public `/p/*` routes (`security.public-journey`, TASK-102;
// `B04-L1-07`, `B04-L2-05`, `B04-L2-06`). Every statement starts from the same
// `served` row, so the page and its media apply one access rule and a
// revocation, expiry, archive or withdrawal takes effect on the next request.
// A state that cannot be served reads as `null`, whatever its cause.

/**
 * The publication the link `?1` (token hash) serves at `?2` (canonical UTC
 * text): the link is active and unexpired, the project is not archived unless
 * this is its `Final Handover` link, and the publication (the pinned one of a
 * `Final Handover` link, else the project's current one) belongs to the
 * link's project and is not withdrawn. No row otherwise.
 */
const SERVED_PUBLICATION_CTE = `WITH served AS (
  SELECT pub.id AS publication_id, pub.project_id, pub.payload_json, p.publication_cadence_days
  FROM share_link l
  JOIN project p ON p.id = l.project_id
  JOIN client_journey j ON j.project_id = l.project_id
  JOIN client_publication pub
    ON pub.id = CASE WHEN l.final_handover = 1 THEN l.pinned_publication_id ELSE j.current_publication_id END
   AND pub.project_id = l.project_id
  WHERE l.token_hash = ?1
    AND l.status = 'active'
    AND (l.expires_at IS NULL OR l.expires_at > ?2)
    AND (p.archived_at IS NULL OR l.final_handover = 1)
    AND NOT EXISTS (SELECT 1 FROM client_publication_withdrawal w WHERE w.publication_id = pub.id)
)`;

/** Deliverables of the served publication that are neither withdrawn nor a tombstoned file. */
const AVAILABLE_ASSETS_SQL = `FROM served
  JOIN client_publication_asset a ON a.publication_id = served.publication_id
  LEFT JOIN file_revision r ON r.id = a.file_revision_id
  LEFT JOIN file_object f ON f.id = r.file_object_id
  WHERE f.deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM client_asset_withdrawal w WHERE w.asset_id = a.id)`;

const SERVED_PAGE_SQL = `${SERVED_PUBLICATION_CTE}
  SELECT payload_json AS payloadJson, publication_cadence_days AS cadenceDays FROM served`;

const AVAILABLE_ASSET_IDS_SQL = `${SERVED_PUBLICATION_CTE}
  SELECT a.public_id AS assetId ${AVAILABLE_ASSETS_SQL}`;

const WITHDRAWN_VERSIONS_SQL = `${SERVED_PUBLICATION_CTE}
  SELECT pub.pub_version AS version
  FROM served
  JOIN client_publication_withdrawal w ON w.project_id = served.project_id
  JOIN client_publication pub ON pub.id = w.publication_id`;

/** `?3` is the public asset id; the title comes from the published payload, never the stored file name. */
const PUBLIC_MEDIA_SQL = `${SERVED_PUBLICATION_CTE}
  SELECT r.object_key AS objectKey, r.content_type AS contentType, r.byte_size AS byteSize,
         (SELECT json_extract(d.value, '$.title') FROM json_each(served.payload_json, '$.deliverables') d
          WHERE json_extract(d.value, '$.assetId') = a.public_id AND json_extract(d.value, '$.available') = 1) AS title
  ${AVAILABLE_ASSETS_SQL}
    AND a.public_id = ?3 AND a.file_revision_id IS NOT NULL`;

export interface PublicJourney {
  /** The stored snapshot with unavailable deliverables marked and withdrawn versions out of the release log. */
  readonly snapshot: ClientSnapshot;
  /** The project's current `publication_cadence_days`, for freshness at render time. */
  readonly cadenceDays: number;
}

/**
 * The publication a well-formed `token` serves at `now` (epoch ms), read in
 * one `batch()` (one consistent snapshot, the same statements for every
 * token), or `null`. Throws when the stored payload is not a
 * `clientSnapshotSchema` DTO, so a broken one is never shown in part.
 */
export async function readPublicJourney(d1: D1Database, token: string, now: number): Promise<PublicJourney | null> {
  const tokenHash = await hashShareLinkToken(token);
  const instant = epochMsToInstant(now);
  const [pages, assets, withdrawals] = await d1.batch(
    [SERVED_PAGE_SQL, AVAILABLE_ASSET_IDS_SQL, WITHDRAWN_VERSIONS_SQL].map((sql) =>
      d1.prepare(sql).bind(tokenHash, instant),
    ),
  );
  const [page] = (pages?.results ?? []) as { payloadJson: string; cadenceDays: number }[];
  if (page === undefined) {
    return null;
  }
  const snapshot = clientSnapshotSchema.parse(JSON.parse(page.payloadJson));
  const availableIds = new Set(((assets?.results ?? []) as { assetId: string }[]).map((row) => row.assetId));
  const withdrawnVersions = new Set(((withdrawals?.results ?? []) as { version: number }[]).map((row) => row.version));
  return {
    snapshot: {
      ...snapshot,
      deliverables: snapshot.deliverables.map((deliverable) => ({
        ...deliverable,
        available: deliverable.available && availableIds.has(deliverable.assetId),
      })),
      releaseLog: snapshot.releaseLog.filter((entry) => !withdrawnVersions.has(entry.version)),
    },
    cadenceDays: page.cadenceDays,
  };
}

export interface PublicMedia {
  readonly objectKey: string;
  readonly contentType: FileContentType;
  readonly byteSize: number;
  /** The deliverable's published title. */
  readonly title: string;
}

/**
 * The file of deliverable `assetId` in the publication a well-formed `token`
 * serves at `now`, or `null`: one statement re-checks everything the page
 * checks plus the deliverable's withdrawal and file tombstone. A deliverable
 * the payload does not list as available is not served.
 */
export async function findPublicMedia(
  d1: D1Database,
  token: string,
  assetId: string,
  now: number,
): Promise<PublicMedia | null> {
  const row = await d1
    .prepare(PUBLIC_MEDIA_SQL)
    .bind(await hashShareLinkToken(token), epochMsToInstant(now), assetId)
    .first<Omit<PublicMedia, "title"> & { title: string | null }>();
  return row === null || row.title === null ? null : { ...row, title: row.title };
}
