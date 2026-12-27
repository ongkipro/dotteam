import { createHmac, hkdfSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deriveWebhookSecret,
  usableWebhookMasterSecret,
  verifyWebhookSignature,
} from "../../src/lib/integrations/github-signature";

// TASK-123 per-mapping webhook secret and signature (`B05-L1-07`). Expected
// values come from `node:crypto`, not from the helper under test.

const MASTER = "unit-only-synthetic-webhook-master-0123456789";
const MAPPING = "11111111-1111-4111-8111-111111111111";
const OTHER_MAPPING = "22222222-2222-4222-8222-222222222222";
const BODY = new TextEncoder().encode('{"zen":"Synthetic delivery \u2713"}');

function expectedSecret(master: string, mappingId: string): string {
  return Buffer.from(hkdfSync("sha256", master, "", `dotteam:github-webhook-secret:v1:${mappingId}`, 32)).toString("hex");
}

function signatureOf(secret: string, body: Uint8Array = BODY): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

afterEach(() => vi.restoreAllMocks());

describe("derived webhook secret", () => {
  it("is the HKDF-SHA-256 of the master secret and the mapping id, the same every time", async () => {
    const secret = await deriveWebhookSecret(MASTER, MAPPING);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    expect(secret).toBe(expectedSecret(MASTER, MAPPING));
    expect(await deriveWebhookSecret(`  ${MASTER}\n`, MAPPING)).toBe(secret);
  });

  it("differs per mapping and per master secret", async () => {
    const secret = await deriveWebhookSecret(MASTER, MAPPING);
    expect(await deriveWebhookSecret(MASTER, OTHER_MAPPING)).not.toBe(secret);
    expect(await deriveWebhookSecret(`${MASTER}-rotated`, MAPPING)).not.toBe(secret);
  });

  it("refuses an empty mapping id", async () => {
    await expect(deriveWebhookSecret(MASTER, "")).rejects.toThrow(TypeError);
  });
});

describe("master secret", () => {
  it.each([undefined, "", " ".repeat(40), "x".repeat(31), `${" ".repeat(10)}${"x".repeat(31)}${" ".repeat(10)}`])(
    "fails closed for %j",
    async (secret) => {
      expect(usableWebhookMasterSecret(secret)).toBeNull();
      await expect(deriveWebhookSecret(secret, MAPPING)).rejects.toThrow("GITHUB_WEBHOOK_MASTER_SECRET");
      await expect(verifyWebhookSignature(secret, MAPPING, BODY, signatureOf("x"))).rejects.toThrow(
        "GITHUB_WEBHOOK_MASTER_SECRET",
      );
    },
  );

  it("accepts 32 characters after trimming", () => {
    expect(usableWebhookMasterSecret(` ${"x".repeat(32)} `)).toBe("x".repeat(32));
  });
});

describe("signature verification", () => {
  it("accepts GitHub's signature over the raw body", async () => {
    const header = signatureOf(expectedSecret(MASTER, MAPPING));
    expect(await verifyWebhookSignature(MASTER, MAPPING, BODY, header)).toBe(true);
  });

  it("refuses another mapping's signature, another body and a flipped digit", async () => {
    const secret = expectedSecret(MASTER, MAPPING);
    const valid = signatureOf(secret);
    const flipped = `${valid.slice(0, -1)}${valid.endsWith("0") ? "1" : "0"}`;
    expect(await verifyWebhookSignature(MASTER, OTHER_MAPPING, BODY, valid)).toBe(false);
    expect(await verifyWebhookSignature(MASTER, MAPPING, new Uint8Array([...BODY, 10]), valid)).toBe(false);
    expect(await verifyWebhookSignature(MASTER, MAPPING, BODY, flipped)).toBe(false);
  });

  it("refuses a missing or malformed header", async () => {
    const hex = signatureOf(expectedSecret(MASTER, MAPPING)).slice("sha256=".length);
    for (const header of [
      null,
      undefined,
      "",
      hex,
      `sha1=${hex}`,
      `sha256=${hex.toUpperCase()}`,
      `sha256=${hex.slice(2)}`,
      `sha256=${hex}00`,
      ` sha256=${hex}`,
      `sha256=${hex} `,
      `sha256=${"g".repeat(64)}`,
    ]) {
      expect(await verifyWebhookSignature(MASTER, MAPPING, BODY, header), String(header)).toBe(false);
    }
  });

  it("refuses non-hex digits that a lenient parser would read as the right byte", async () => {
    const secret = expectedSecret(MASTER, MAPPING);
    // A body whose signature has a zero byte: `zz` parses to `NaN`, stored as 0, and `0z` to 0.
    for (let attempt = 0; ; attempt += 1) {
      const body = new TextEncoder().encode(`synthetic ${attempt}`);
      const pairs: string[] = signatureOf(secret, body).slice("sha256=".length).match(/../g) ?? [];
      const zero = pairs.indexOf("00");
      if (zero === -1) continue;
      expect(await verifyWebhookSignature(MASTER, MAPPING, body, `sha256=${pairs.join("")}`)).toBe(true);
      for (const lenient of ["zz", "0z"]) {
        pairs[zero] = lenient;
        expect(await verifyWebhookSignature(MASTER, MAPPING, body, `sha256=${pairs.join("")}`), lenient).toBe(false);
      }
      return;
    }
  });

  it("leaves the comparison to the constant-time Web Crypto verify", async () => {
    const verify = vi.spyOn(crypto.subtle, "verify");
    const sign = vi.spyOn(crypto.subtle, "sign");
    await verifyWebhookSignature(MASTER, MAPPING, BODY, `sha256=${"0".repeat(64)}`);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
  });
});
