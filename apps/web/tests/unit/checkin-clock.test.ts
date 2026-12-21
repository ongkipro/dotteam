import { describe, expect, it } from "vitest";
import { checkinWibDate, isCheckinPromptOpen, wibDayBounds } from "../../src/lib/checkins/checkin-clock";

// TASK-064 check-in clock (`B02-L2-16`, `B02-L1-07`, DEC-013, DEC-022): the
// WIB date and the 16:30 WIB Monday–Friday prompt come from the server clock.
// 2026-12-21 is a Monday; WIB is UTC+07:00 with no daylight saving.

const at = (instant: string): number => Date.parse(instant);

describe("checkinWibDate", () => {
  it("puts an instant after 17:00 UTC on the next WIB date", () => {
    expect(checkinWibDate(at("2026-12-21T16:59:59Z"))).toBe("2026-12-21");
    expect(checkinWibDate(at("2026-12-21T17:00:00Z"))).toBe("2026-12-22");
    expect(checkinWibDate(at("2026-12-21T17:00:01Z"))).toBe("2026-12-22");
  });

  it("crosses month and year ends", () => {
    expect(checkinWibDate(at("2026-12-31T17:30:00Z"))).toBe("2027-01-01");
  });
});

describe("wibDayBounds", () => {
  it("spans 17:00 UTC of the previous day to 17:00 UTC of the WIB date", () => {
    expect(wibDayBounds("2026-12-22")).toEqual({ start: "2026-12-21T17:00:00Z", end: "2026-12-22T17:00:00Z" });
  });
});

describe("isCheckinPromptOpen", () => {
  it("is closed at 16:29 WIB on a weekday", () => {
    // 16:29 WIB = 09:29 UTC.
    expect(isCheckinPromptOpen(at("2026-12-21T09:29:59Z"), false)).toBe(false);
  });

  it("opens at 16:30 WIB on a weekday and stays open to the end of the WIB day", () => {
    expect(isCheckinPromptOpen(at("2026-12-21T09:30:00Z"), false)).toBe(true);
    // 23:59 WIB Monday.
    expect(isCheckinPromptOpen(at("2026-12-21T16:59:59Z"), false)).toBe(true);
    // 00:00 WIB Tuesday: a new day, before 16:30.
    expect(isCheckinPromptOpen(at("2026-12-21T17:00:00Z"), false)).toBe(false);
  });

  it("opens on Friday and stays closed on Saturday and Sunday", () => {
    expect(isCheckinPromptOpen(at("2026-12-25T09:30:00Z"), false)).toBe(true);
    // Saturday 16:30 and 20:00 WIB.
    expect(isCheckinPromptOpen(at("2026-12-26T09:30:00Z"), false)).toBe(false);
    expect(isCheckinPromptOpen(at("2026-12-26T13:00:00Z"), false)).toBe(false);
    // Sunday 18:00 WIB.
    expect(isCheckinPromptOpen(at("2026-12-27T11:00:00Z"), false)).toBe(false);
  });

  it("uses the WIB weekday, not the UTC one", () => {
    // Friday 23:30 UTC is Saturday 06:30 WIB; Sunday 23:30 UTC is Monday 06:30 WIB.
    expect(isCheckinPromptOpen(at("2026-12-25T23:30:00Z"), false)).toBe(false);
    // Sunday 10:00 UTC is Sunday 17:00 WIB.
    expect(isCheckinPromptOpen(at("2026-12-27T10:00:00Z"), false)).toBe(false);
  });

  it("is closed once the member has checked in that day", () => {
    expect(isCheckinPromptOpen(at("2026-12-21T10:00:00Z"), true)).toBe(false);
  });
});
