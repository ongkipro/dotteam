import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  OWNER_BOOTSTRAP_AUDIT_ACTION,
  bootstrapOwner,
} from "../../src/lib/auth/bootstrap-owner";
import {
  TEST_OWNER,
  bootstrapTestOwner,
  countRows,
  postAuth,
  postJson,
  resetAuthTables,
} from "../helpers/auth-fixtures";

beforeEach(async () => {
  await resetAuthTables();
});

describe("controlled owner bootstrap", () => {
  it("creates one active owner with a credential account and an audit event", async () => {
    const result = await bootstrapTestOwner();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const user = await env.DB.prepare(
      "SELECT id, email, name, email_verified, created_at FROM user",
    ).first<{ id: string; email: string; name: string; created_at: string }>();
    expect(user).toMatchObject({
      id: result.userId,
      email: TEST_OWNER.email,
      name: TEST_OWNER.name,
    });
    expect(user?.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    const account = await env.DB.prepare(
      "SELECT provider_id, account_id, password FROM account WHERE user_id = ?",
    )
      .bind(result.userId)
      .first<{ provider_id: string; account_id: string; password: string }>();
    expect(account?.provider_id).toBe("credential");
    expect(account?.account_id).toBe(result.userId);
    expect(account?.password).not.toContain(TEST_OWNER.password);

    const member = await env.DB.prepare(
      "SELECT id, role, status FROM member WHERE user_id = ?",
    )
      .bind(result.userId)
      .first();
    expect(member).toEqual({ id: result.memberId, role: "owner", status: "active" });

    const audit = await env.DB.prepare(
      "SELECT actor_id, transport, action, resource_type, resource_id, payload_json FROM audit_event",
    ).all<Record<string, string>>();
    expect(audit.results).toEqual([
      {
        actor_id: result.userId,
        transport: "cli",
        action: OWNER_BOOTSTRAP_AUDIT_ACTION,
        resource_type: "member",
        resource_id: result.memberId,
        payload_json: JSON.stringify({ userId: result.userId, role: "owner" }),
      },
    ]);
    expect(audit.results[0]?.payload_json).not.toContain(TEST_OWNER.password);
  });

  it("refuses a second run once any owner exists and writes nothing", async () => {
    expect((await bootstrapTestOwner()).ok).toBe(true);

    const second = await bootstrapTestOwner({
      email: "second-owner@dotteam.test",
      name: "Second Synthetic Owner",
      password: "another-synthetic-passphrase",
    });

    expect(second).toEqual({ ok: false, reason: "OWNER_EXISTS" });
    expect(await countRows("user")).toBe(1);
    expect(await countRows("account")).toBe(1);
    expect(await countRows("member")).toBe(1);
    expect(await countRows("audit_event")).toBe(1);
  });

  it("still refuses when the only owner is suspended", async () => {
    expect((await bootstrapTestOwner()).ok).toBe(true);
    await env.DB.prepare("UPDATE member SET status = 'suspended'").run();

    const second = await bootstrapTestOwner({
      ...TEST_OWNER,
      email: "replacement@dotteam.test",
    });

    expect(second).toEqual({ ok: false, reason: "OWNER_EXISTS" });
    expect(await countRows("user")).toBe(1);
  });

  it("lets only one of two concurrent bootstraps commit", async () => {
    const results = await Promise.all([
      bootstrapTestOwner(),
      bootstrapTestOwner({ ...TEST_OWNER, email: "racer@dotteam.test" }),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, reason: "OWNER_EXISTS" },
    ]);
    expect(await countRows("member")).toBe(1);
    expect(await countRows("user")).toBe(1);
    expect(await countRows("audit_event")).toBe(1);
  });

  it("rejects invalid input before writing", async () => {
    const hashPassword = () => Promise.resolve("unused");
    await expect(
      bootstrapOwner(env.DB, { ...TEST_OWNER, password: "short" }, { hashPassword }),
    ).rejects.toThrow(RangeError);
    await expect(
      bootstrapOwner(env.DB, { ...TEST_OWNER, email: "not-an-email" }, { hashPassword }),
    ).rejects.toThrow(RangeError);
    expect(await countRows("user")).toBe(0);
  });
});

describe("no public activation path", () => {
  const ip = "198.51.100.10";

  it("rejects public email sign-up and creates no user", async () => {
    const response = await postAuth(
      "/sign-up/email",
      { email: "intruder@dotteam.test", password: "intruder-passphrase-1", name: "Intruder" },
      { ip },
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });
    expect(await countRows("user")).toBe(0);
  });

  it.each([
    "/api/bootstrap",
    "/api/setup",
    "/api/v1/bootstrap",
    "/api/v1/owner",
    "/api/auth/bootstrap",
    "/api/auth/organization/create",
    "/api/auth/admin/create-user",
    "/api/auth/sign-in/anonymous",
    "/api/auth/sign-in/magic-link",
    "/api/auth/sign-in/social",
  ])("POST %s cannot create an account or an owner", async (path) => {
    const response = await postJson(
      path,
      {
        email: "intruder@dotteam.test",
        password: "intruder-passphrase-1",
        name: "Intruder",
        provider: "github",
        role: "owner",
      },
      { ip },
    );

    expect(response.ok).toBe(false);
    expect(await countRows("user")).toBe(0);
    expect(await countRows("member")).toBe(0);
  });
});
