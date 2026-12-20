import type {
  InvitationListResponse,
  MemberDirectoryResponse,
} from "@dotteam/shared/contracts/members";
import {
  INVITATION_LIST_RESOURCE,
  INVITATION_LIST_SORT,
  listInvitations,
} from "../src/lib/members/invitation-list";
import {
  MEMBER_DIRECTORY_RESOURCE,
  MEMBER_DIRECTORY_SORT,
  listMemberDirectory,
} from "../src/lib/members/member-directory";
import { apiError } from "./api-error";
import { readTextKeyedPage, withActorScope } from "./teams";

// Member directory and invitation list routes (TASK-040,
// `identity.directory`) behind the `/api/v1/*` session and active-member
// gate, with the actor scope re-read from D1 on every request (TASK-050).

export const API_MEMBERS_PATH = "/api/v1/members" as const;
export const API_INVITATIONS_PATH = "/api/v1/invitations" as const;

/**
 * `GET /api/v1/members?cursor&limit`: active members for everyone; the
 * `owner` also gets non-active members, email, status and version.
 */
export const handleListMembers = withActorScope(async (c, db, scope) => {
  const page = await readTextKeyedPage(c, {
    actorId: scope.userId,
    resource: MEMBER_DIRECTORY_RESOURCE,
    filters: {},
    sort: MEMBER_DIRECTORY_SORT,
  });
  if (!page.ok) {
    return page.response;
  }
  const rows = await listMemberDirectory(db, scope, {
    after: page.after,
    fetchLimit: page.page.fetchLimit,
  });
  const listed = await page.page.toPage(rows, (row) => ({ sortValue: row.name, id: row.item.id }));
  const body: MemberDirectoryResponse = { ...listed, items: listed.items.map((row) => row.item) };
  return c.json(body, 200);
});

/** `GET /api/v1/invitations?cursor&limit`: `owner` only; never a token or its hash. */
export const handleListInvitations = withActorScope(async (c, db, scope) => {
  if (scope.role !== "owner") {
    return apiError(c, "FORBIDDEN");
  }
  const page = await readTextKeyedPage(c, {
    actorId: scope.userId,
    resource: INVITATION_LIST_RESOURCE,
    filters: {},
    sort: INVITATION_LIST_SORT,
  });
  if (!page.ok) {
    return page.response;
  }
  const rows = await listInvitations(db, { after: page.after, fetchLimit: page.page.fetchLimit });
  const body: InvitationListResponse = await page.page.toPage(rows, (row) => ({
    sortValue: row.createdAt,
    id: row.id,
  }));
  return c.json(body, 200);
});
