import * as contract from "@dotteam/shared/contracts/clients";
import { describe, expect, it } from "vitest";
import { accepts, issuePaths } from "../helpers/process-contract-fixture";
import * as f from "../helpers/records-contract-fixture";

// TASK-196: the client directory, its contacts and the client of a project.

describe("frozen names and limits", () => {
  it("keeps every enum, limit and reason", () => {
    expect(contract.CLIENT_RECORD_STATUSES).toEqual(["active", "archived"]);
    expect(contract.CLIENT_RECORD_LIST_STATUSES).toEqual(["active", "archived", "all"]);
    expect(contract.CLIENT_RECORD_ACCESS).toEqual(["leader", "staff"]);
    expect(contract.CLIENT_RECORD_EDITABLE_FIELDS).toEqual([
      "name", "contractReference", "contractStartOn", "contractEndOn", "servicePackage", "scopeSummary", "notes",
    ]);
    expect(contract.CLIENT_CONTACT_EDITABLE_FIELDS).toEqual(["name", "roleTitle", "email", "phone"]);
    const limits = Object.fromEntries(Object.entries(contract).filter(([, value]) => typeof value === "number"));
    expect(limits).toEqual({
      CLIENT_RECORD_NAME_MAX_LENGTH: 120,
      CLIENT_RECORD_CONTRACT_REFERENCE_MAX_LENGTH: 120,
      CLIENT_RECORD_SERVICE_PACKAGE_MAX_LENGTH: 500,
      CLIENT_RECORD_SCOPE_SUMMARY_MAX_LENGTH: 4000,
      CLIENT_RECORD_NOTES_MAX_LENGTH: 4000,
      CLIENT_CONTACT_NAME_MAX_LENGTH: 120,
      CLIENT_CONTACT_ROLE_TITLE_MAX_LENGTH: 120,
      CLIENT_CONTACT_EMAIL_MAX_LENGTH: 254,
      CLIENT_CONTACT_PHONE_MAX_LENGTH: 40,
      CLIENT_CONTACTS_MAX: 50,
    });
    expect(contract.CLIENT_RECORD_REJECTION_REASONS).toEqual({
      projectClosed: "PROJECT_CLOSED",
      archived: "CLIENT_ARCHIVED",
      notArchived: "CLIENT_NOT_ARCHIVED",
      nameTaken: "CLIENT_NAME_TAKEN",
    });
  });
});

describe("directory", () => {
  it("lists active clients unless asked otherwise", () => {
    expect(contract.clientRecordListQuerySchema.parse({})).toEqual({ status: "active" });
    for (const status of ["active", "archived", "all"]) expect(accepts(contract.clientRecordListQuerySchema, { status })).toBe(true);
    for (const status of ["removed", "", null]) expect(accepts(contract.clientRecordListQuerySchema, { status })).toBe(false);
  });

  it("counts at most 50 contacts", () => {
    expect(accepts(contract.clientRecordListItemSchema, { ...f.clientItem, contactCount: 50 })).toBe(true);
    expect(accepts(contract.clientRecordListItemSchema, { ...f.clientItem, contactCount: 51 })).toBe(false);
  });
});

describe("contract dates", () => {
  const DATES = [
    ["2026-02-01", "2026-02-01", true],
    ["2026-02-01", "2026-01-31", false],
    [null, "2026-01-31", true],
    ["2026-02-01", null, true],
    ["2026-02-30", null, false],
    [null, "31.01.2026", false],
  ] as const;

  it.each([
    ["a new client", contract.clientRecordCreateRequestSchema, { name: "Toko" }],
    ["a change", contract.clientRecordUpdateRequestSchema, f.VERSION],
    ["an answer", contract.clientRecordDetailSchema, f.client],
  ] as const)("are real days in order in %s", (_, schema, value) => {
    for (const [contractStartOn, contractEndOn, valid] of DATES) {
      expect(accepts(schema, { ...value, contractStartOn, contractEndOn }), `${contractStartOn} ${contractEndOn}`).toBe(valid);
    }
    expect(issuePaths(schema, { ...value, contractStartOn: "2026-02-01", contractEndOn: "2026-01-31" })).toEqual({
      contractEndOn: ["The contract cannot end before it starts."],
    });
  });
});

describe("contacts", () => {
  it.each([
    ["new", contract.clientContactCreateRequestSchema, { name: "Citra" }],
    ["changed", contract.clientContactUpdateRequestSchema, f.VERSION],
  ] as const)("have an email address that can be one, when %s", (_, schema, value) => {
    const email = (length: number) => `${"a".repeat(length - "@example.test".length)}@example.test`;
    for (const valid of ["citra@example.test", "a.b+c@mail.example.test", email(254)]) expect(accepts(schema, { ...value, email: valid }), valid).toBe(true);
    expect(issuePaths(schema, { ...value, email: email(255) })).toEqual({ email: ["Use at most 254 characters."] });
    for (const wrong of ["citra", "citra@example", "@example.test", "a b@example.test", "a@b@example.test", "a@example.test\nb", "a\u0000b@example.test", "a\u007fb@example.test", "a\ud800b@example.test"]) {
      expect(issuePaths(schema, { ...value, email: wrong }), wrong).toHaveProperty("email");
    }
  });

  it("are at most 50 in an answer", () => {
    const contacts = (count: number) => Array.from({ length: count }, (_, index) => ({ ...f.contact, id: `contact-${index}` }));
    const full = { ...f.client, contacts: contacts(50), allowedActions: { ...f.client.allowedActions, addContact: false } };
    expect(accepts(contract.clientRecordDetailSchema, full)).toBe(true);
    expect(accepts(contract.clientRecordDetailSchema, { ...full, contacts: contacts(51) })).toBe(false);
    expect(issuePaths(contract.clientRecordDetailSchema, { ...full, allowedActions: f.client.allowedActions })).toEqual({ "": ["The client takes no more contacts."] });
  });

  it("leave nothing but an id behind", () => {
    for (const [key, value] of Object.entries(f.contact)) {
      if (key === "id") continue;
      expect(accepts(contract.clientContactRemovalResponseSchema, { ok: true, id: "contact-1", status: "removed", [key]: value }), key).toBe(false);
    }
    expect(accepts(contract.clientContactRemovalResponseSchema, { ok: true, id: "contact-1", status: "active" })).toBe(false);
  });
});

describe("actions a client offers", () => {
  const offers = (status: string, action: string) =>
    accepts(contract.clientRecordDetailSchema, { ...f.client, status, allowedActions: { ...f.NO_CLIENT_ACTIONS, [action]: true } });

  it.each([
    ["edit", true, false],
    ["archive", true, false],
    ["unarchive", false, true],
    ["addContact", true, false],
    ["editContact", true, false],
    ["removeContact", true, true],
  ] as const)("%s: active %s, archived %s", (action, active, archived) => {
    expect(offers("active", action)).toBe(active);
    expect(offers("archived", action)).toBe(archived);
  });
});

describe("client of a project", () => {
  it("is only a name for a reader who is no leader", () => {
    expect(accepts(contract.clientRecordNameSchema, { name: "Toko Example" })).toBe(true);
    // Every other field a client has anywhere.
    for (const [key, value] of Object.entries(f.without({ ...f.client, ...f.clientItem }, "name"))) {
      const client = { name: "Toko Example", [key]: value };
      expect(accepts(contract.clientRecordNameSchema, client), key).toBe(false);
      expect(accepts(contract.clientRecordProjectResponseSchema, { ...f.staffClientOfProject, client }), key).toBe(false);
      expect(accepts(contract.clientRecordLinkResponseSchema, { ...f.staffClientOfProject, client, ...f.committed }), key).toBe(false);
    }
    expect(accepts(contract.clientRecordProjectResponseSchema, { ...f.staffClientOfProject, client: f.clientRef })).toBe(false);
    expect(accepts(contract.clientRecordProjectResponseSchema, { ...f.leaderClientOfProject, client: { name: "Toko Example" } })).toBe(false);
  });

  it.each([
    ["read", contract.clientRecordProjectResponseSchema, {}],
    ["written", contract.clientRecordLinkResponseSchema, f.committed],
  ] as const)("offers nothing to Staff and unlinks only a client that is there, when %s", (_, schema, extra) => {
    for (const allowedActions of [{ link: true, unlink: false }, { link: false, unlink: true }]) {
      expect(accepts(schema, { ...f.staffClientOfProject, ...extra, allowedActions })).toBe(false);
      expect(accepts(schema, { ...f.leaderClientOfProject, ...extra, allowedActions })).toBe(true);
      expect(accepts(schema, { ...f.leaderClientOfProject, ...extra, allowedActions, client: null })).toBe(allowedActions.link);
    }
    for (const status of ["active", "archived"]) {
      expect(accepts(schema, { ...f.leaderClientOfProject, ...extra, client: { ...f.clientRef, status } })).toBe(true);
    }
  });

  it("is named or cleared on purpose", () => {
    expect(issuePaths(contract.clientRecordLinkRequestSchema, f.VERSION)).toHaveProperty("clientId");
  });
});
