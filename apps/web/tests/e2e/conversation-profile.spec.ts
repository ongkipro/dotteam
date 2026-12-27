import { expect, test } from "@playwright/test";
import { openPersonaApi, OWNER_PERSONA } from "./helpers/session-personas";

// TASK-112 (`HM-L1-05`): `HYBRID_MESSAGES` of `helpers/conversation-profile.ts`
// reaches the Worker that Playwright starts, over the empty value in
// `wrangler.jsonc`. The off profile has its own specs, `messages-off*`.

test("the Worker of the normal profile has every message feature on, except direct messages", async () => {
  const api = await openPersonaApi(OWNER_PERSONA);
  try {
    const capabilities = await api.get("/api/v1/conversations/capabilities");
    expect(capabilities.status()).toBe(200);
    expect(await capabilities.json()).toEqual({
      ok: true,
      rooms: true,
      dms: false,
      saves: true,
      taskLinking: true,
      messageSearch: true,
    });
    expect((await api.get("/api/v1/conversations")).status()).toBe(200);
  } finally {
    await api.dispose();
  }
});
