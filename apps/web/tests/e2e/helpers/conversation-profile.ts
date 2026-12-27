import process from "node:process";
import { CONVERSATION_FLAGS } from "@dotteam/shared/contracts/conversations";

// Messages profile of one Playwright run (TASK-112, `HM-L1-05`, `HM-R6`),
// chosen when the process starts and never per request. The normal profile
// turns every feature on; `DOTTEAM_E2E_MESSAGES=off` starts the same Worker
// with all of them off and runs only the `messages-off*` specs, which the
// normal profile ignores. So each profile runs exactly the specs it lists and
// none is skipped. `run-shards.mjs` hands its environment to every shard.

const profile = process.env.DOTTEAM_E2E_MESSAGES ?? "on";
if (profile !== "on" && profile !== "off") {
  throw new Error("DOTTEAM_E2E_MESSAGES must be on or off");
}

const OFF_SPECS = "**/messages-off*.spec.ts";

/** Value of the Worker variable `HYBRID_MESSAGES`. */
export const E2E_HYBRID_MESSAGES = profile === "off" ? "" : CONVERSATION_FLAGS.join(",");

/** The spec files of this profile, for `playwright.config.ts`. */
export const E2E_SPEC_SELECTION =
  profile === "off" ? { testMatch: OFF_SPECS } : { testMatch: "**/*.spec.ts", testIgnore: OFF_SPECS };
