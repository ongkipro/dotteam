import { MutationObserver, onlineManager, type MutationObserverOptions } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ApiError } from "../../src/app/api/client";
import { queryClient } from "../../src/app/query-client";

// REPAIR-OFFLINE-COMMANDS: what the client of the app does with a command
// while the browser is offline. The screens are covered in `offline-commands.spec.ts`.

beforeEach(() => {
  queryClient.mount();
  onlineManager.setOnline(false);
});

afterEach(() => {
  onlineManager.setOnline(true);
  queryClient.unmount();
  queryClient.clear();
});

/** A command that has no answer while offline, as `apiRequest` reports it. */
function command(options: Pick<MutationObserverOptions<string, ApiError, string>, "networkMode"> = {}) {
  const sent: string[] = [];
  const observer = new MutationObserver<string, ApiError, string>(queryClient, {
    ...options,
    mutationFn: async (key) => {
      sent.push(key);
      if (onlineManager.isOnline()) return "stored";
      throw new ApiError({ status: 0, code: "TEMPORARILY_UNAVAILABLE", message: "No answer.", requestId: null });
    },
  });
  return { sent, observer };
}

it("a command without a network fails at once and is not sent by itself later", async () => {
  const { sent, observer } = command();
  const outcome = observer.mutate("key-1").catch((error: ApiError) => error.status);
  // Before any answer: it was sent and does not wait.
  await Promise.resolve();
  expect(observer.getCurrentResult().isPaused).toBe(false);
  expect(await outcome).toBe(0);
  onlineManager.setOnline(true);
  await queryClient.resumePausedMutations();
  expect(sent).toEqual(["key-1"]);
  expect(await observer.mutate("key-1")).toBe("stored");
  expect(sent).toEqual(["key-1", "key-1"]);
});

it("a read mark that asks to wait is sent once when the network is back", async () => {
  const { sent, observer } = command({ networkMode: "online" });
  const outcome = observer.mutate("message-1");
  await expect.poll(() => observer.getCurrentResult().isPaused).toBe(true);
  expect(sent).toEqual([]);
  onlineManager.setOnline(true);
  expect(await outcome).toBe("stored");
  expect(sent).toEqual(["message-1"]);
});
