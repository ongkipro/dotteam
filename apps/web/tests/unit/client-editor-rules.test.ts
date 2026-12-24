import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import {
  dialogWriteError,
  IntentKeys,
  isSourcesChanged,
  isVersionConflict,
  OWNER_ONLY_PUBLISH,
  publishBlockedReason,
  publishRefusal,
  refusalMessage,
  SOURCES_CHANGED_DETAIL,
  type PublishReadiness,
} from "../../src/app/features/client-editor/publication-rules";

const FEATURE_DIR = fileURLToPath(new URL("../../src/app/features/client-editor/", import.meta.url));

const ready: PublishReadiness = {
  draftVersion: 3,
  unsavedChanges: false,
  draftChangedElsewhere: false,
  preview: { status: "shown", draftVersion: 3 },
  sourcesChanged: false,
};

function apiError(code: string, reason: string | null = null, fieldErrors: Record<string, string[]> = {}): ApiError {
  return Object.assign(Object.create(ApiError.prototype) as ApiError, { code, reason, fieldErrors, message: "Server message." });
}

describe("publish readiness", () => {
  it("allows only a saved draft whose own preview is on screen", () => {
    expect(publishBlockedReason(ready)).toBeNull();
    const blocked: Partial<PublishReadiness>[] = [
      { draftVersion: null },
      { unsavedChanges: true },
      { draftChangedElsewhere: true },
      { preview: { status: "loading" } },
      { preview: { status: "refused" } },
      { preview: { status: "failed" } },
      { preview: { status: "shown", draftVersion: 2 } },
      { sourcesChanged: true },
    ];
    for (const patch of blocked) expect(publishBlockedReason({ ...ready, ...patch }), JSON.stringify(patch)).not.toBeNull();
  });

  it("follows allowedActions and names the owner gate only on a strategic project", () => {
    expect(publishRefusal({ publish: true }, true)).toBeNull();
    expect(publishRefusal({ publish: false }, true)).toBe(OWNER_ONLY_PUBLISH);
    expect(publishRefusal({ publish: false }, false)).not.toBe(OWNER_ONLY_PUBLISH);
  });
});

describe("refusals", () => {
  it("tells the two 409s apart", () => {
    const sources = apiError("VERSION_CONFLICT", "sources_changed");
    const version = apiError("VERSION_CONFLICT");
    expect([isSourcesChanged(sources), isVersionConflict(sources)]).toEqual([true, false]);
    expect([isSourcesChanged(version), isVersionConflict(version)]).toEqual([false, true]);
    expect(dialogWriteError(version)).toEqual({ kind: "conflict" });
  });

  it("never says a person changed the sources", () => {
    expect(SOURCES_CHANGED_DETAIL).not.toMatch(/someone|somebody|another|person|member|elsewhere/i);
  });

  it("words a withdrawn version, a server refusal and a lost connection", () => {
    expect(refusalMessage(apiError("TRANSITION_REJECTED", "publication_withdrawn"))).toMatch(/already withdrawn/);
    expect(refusalMessage(apiError("TRANSITION_REJECTED", "unknown_reason"))).toBe("Server message.");
    expect(refusalMessage(new TypeError("fetch failed"))).toMatch(/not saved/);
    expect(dialogWriteError(apiError("VALIDATION_FAILED", null, { approvedOn: ["Too early."] }))).toEqual({
      kind: "fields",
      fields: { approvedOn: "Too early." },
      message: "Server message.",
    });
  });
});

describe("intent keys", () => {
  it("reuses a key for a retry and mints one for a new body or a settled intent", () => {
    const keys = new IntentKeys();
    const first = keys.keyFor("save", { a: 1 });
    expect(first).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(keys.keyFor("save", { a: 1 })).toBe(first);
    expect(keys.keyFor("publish", { a: 1 })).not.toBe(first);
    const changed = keys.keyFor("save", { a: 2 });
    expect(changed).not.toBe(first);
    keys.settled("save");
    expect(keys.keyFor("save", { a: 2 })).not.toBe(changed);
  });
});

describe("source contract", () => {
  const sources = readdirSync(FEATURE_DIR).map((name) => ({ name, text: readFileSync(`${FEATURE_DIR}${name}`, "utf8") }));

  it("frames the preview without scripts, popups or downloads", () => {
    const sandboxes = sources.flatMap(({ text }) => [...text.matchAll(/sandbox="([^"]*)"/g)].map((match) => match[1]));
    expect(sandboxes).toEqual(["allow-same-origin"]);
    expect(sources.filter(({ text }) => /allow-(scripts|popups|downloads)/.test(text))).toEqual([]);
  });

  it("renders no page header element and publishes only from the dialog", () => {
    expect(sources.filter(({ text }) => /<header\b/.test(text))).toEqual([]);
    expect(sources.filter(({ text }) => text.includes("usePublishClientJourney")).map(({ name }) => name)).toEqual([
      "publish-dialog.tsx",
    ]);
  });
});
