import { createHash } from "node:crypto";
import { SHARE_LINK_TOKEN_PATTERN } from "@dotteam/shared/contracts/client-journey";
import { describe, expect, it } from "vitest";
import {
  SHARE_LINK_TOKEN_LENGTH,
  generateShareLinkToken,
  hashShareLinkToken,
  isShareLinkTokenShape,
} from "../../src/lib/client-journey/share-link-token";

// TASK-097 share-link tokens (`B04-L1-03`, `security.share-link-token`): 32
// random bytes as unpadded base64url, the `^[A-Za-z0-9_-]{43}$` shape check
// every `/p/*` segment passes before any D1 read, and the SHA-256 hex that is
// the only stored form.

const BASE64URL_ALPHABET = /^[A-Za-z0-9_-]+$/;

describe("generateShareLinkToken", () => {
  it("returns 43 base64url characters that decode to 32 bytes", () => {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const token = generateShareLinkToken();
      expect(token).toHaveLength(SHARE_LINK_TOKEN_LENGTH);
      expect(token).toMatch(BASE64URL_ALPHABET);
      expect(token).not.toMatch(/[+/=]/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      expect(isShareLinkTokenShape(token)).toBe(true);
    }
  });

  it("covers the whole base64url alphabet and never repeats a token", () => {
    const tokens = Array.from({ length: 512 }, () => generateShareLinkToken());
    expect(new Set(tokens).size).toBe(tokens.length);
    const seen = new Set(tokens.join(""));
    for (const character of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") {
      expect(seen.has(character), character).toBe(true);
    }
  });
});

describe("isShareLinkTokenShape", () => {
  const valid = `${"A".repeat(20)}-_${"z9".repeat(10)}a`;

  it("accepts exactly 43 base64url characters, as the shared contract pattern does", () => {
    expect(valid).toHaveLength(43);
    expect(isShareLinkTokenShape(valid)).toBe(true);
    expect(SHARE_LINK_TOKEN_PATTERN.test(valid)).toBe(true);
  });

  it.each([
    ["42 characters", valid.slice(1)],
    ["44 characters", `${valid}A`],
    ["standard base64 plus", `${valid.slice(1)}+`],
    ["standard base64 slash", `${valid.slice(1)}/`],
    ["padding", `${valid.slice(1)}=`],
    ["a dot", `${valid.slice(1)}.`],
    ["a space", `${valid.slice(1)} `],
    ["a trailing newline", `${valid}\n`],
    ["a non-ASCII letter", `${valid.slice(1)}é`],
    ["percent-encoding", `${valid.slice(3)}%2F`],
    ["empty", ""],
  ])("refuses %s", (_label, value) => {
    expect(isShareLinkTokenShape(value)).toBe(false);
  });

  it.each([null, undefined, 43, ["x"], { token: valid }])("refuses the non-string %j", (value) => {
    expect(isShareLinkTokenShape(value)).toBe(false);
  });
});

describe("hashShareLinkToken", () => {
  it("is the lowercase hex SHA-256 of the token's UTF-8 bytes", async () => {
    const token = generateShareLinkToken();
    const hash = await hashShareLinkToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash("sha256").update(token, "utf8").digest("hex"));
    expect(hash).not.toContain(token);
  });

  it("matches a fixed SHA-256 vector and differs for different tokens", async () => {
    // SHA-256("abc"), FIPS 180-2 appendix B.1.
    expect(await hashShareLinkToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const [first, second] = [generateShareLinkToken(), generateShareLinkToken()];
    expect(await hashShareLinkToken(first)).not.toBe(await hashShareLinkToken(second));
    expect(await hashShareLinkToken(first)).toBe(await hashShareLinkToken(first));
  });
});
