import { describe, expect, it } from "vitest";
import {
  readSidebarExpanded,
  SIDEBAR_EXPANDED_STORAGE_KEY,
  writeSidebarExpanded,
} from "../../src/app/features/shell/sidebar-preference";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

const throwingStorage = {
  getItem: (): string | null => {
    throw new DOMException("blocked", "SecurityError");
  },
  setItem: (): void => {
    throw new DOMException("full", "QuotaExceededError");
  },
};

describe("sidebar collapse preference (TASK-038)", () => {
  it("defaults to expanded when nothing usable is stored", () => {
    expect(readSidebarExpanded(undefined)).toBe(true);
    expect(readSidebarExpanded(memoryStorage())).toBe(true);
    expect(readSidebarExpanded(memoryStorage({ [SIDEBAR_EXPANDED_STORAGE_KEY]: "maybe" }))).toBe(true);
    expect(readSidebarExpanded(throwingStorage)).toBe(true);
  });

  it("round-trips collapsed and expanded as the only stored values", () => {
    const storage = memoryStorage();
    writeSidebarExpanded(storage, false);
    expect(storage.values.get(SIDEBAR_EXPANDED_STORAGE_KEY)).toBe("false");
    expect(readSidebarExpanded(storage)).toBe(false);
    writeSidebarExpanded(storage, true);
    expect(storage.values.get(SIDEBAR_EXPANDED_STORAGE_KEY)).toBe("true");
    expect(readSidebarExpanded(storage)).toBe(true);
    expect([...storage.values.keys()]).toEqual([SIDEBAR_EXPANDED_STORAGE_KEY]);
  });

  it("ignores a storage that refuses the write", () => {
    expect(() => writeSidebarExpanded(throwingStorage, false)).not.toThrow();
    expect(() => writeSidebarExpanded(undefined, false)).not.toThrow();
  });
});
