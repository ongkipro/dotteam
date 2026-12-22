import { WORKING_DAY_END_HOUR_WIB, WORKING_DAY_START_HOUR_WIB, workingHoursBetween } from "@dotteam/shared";
import { describe, expect, it } from "vitest";

// TASK-078 `B03-L2-09`: working hours are Mon–Fri 09:00–17:00 WIB (UTC+07:00),
// 8 hours a day, weekends skipped. 2026-12-18 is a Friday.

/** UTC instant of a WIB wall-clock time on a calendar date. */
function wib(date: string, time: string): string {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const utc = new Date(`${date}T00:00:00Z`).getTime() + ((hour - 7) * 60 + minute) * 60_000;
  return `${new Date(utc).toISOString().slice(0, 19)}Z`;
}

describe("workingHoursBetween (Mon–Fri 09:00–17:00 WIB)", () => {
  it("uses the 09:00–17:00 WIB day", () => {
    expect([WORKING_DAY_START_HOUR_WIB, WORKING_DAY_END_HOUR_WIB]).toEqual([9, 17]);
    expect(workingHoursBetween(wib("2026-12-14", "09:00"), wib("2026-12-14", "17:00"))).toBe(8);
  });

  it("counts Fri 16:00 → Wed 16:01 WIB as more than 24 working hours", () => {
    const hours = workingHoursBetween(wib("2026-12-18", "16:00"), wib("2026-12-23", "16:01"));
    expect(hours).toBeCloseTo(24 + 1 / 60, 10);
    expect(hours).toBeGreaterThan(24);
  });

  it("counts Fri 16:00 → Wed 16:00 WIB as exactly 24 working hours", () => {
    expect(workingHoursBetween(wib("2026-12-18", "16:00"), wib("2026-12-23", "16:00"))).toBe(24);
  });

  it("skips the weekend and the hours outside the working day", () => {
    expect(workingHoursBetween(wib("2026-12-18", "16:00"), wib("2026-12-21", "09:30"))).toBe(1.5);
    expect(workingHoursBetween(wib("2026-12-19", "10:00"), wib("2026-12-20", "15:00"))).toBe(0);
    expect(workingHoursBetween(wib("2026-12-14", "06:00"), wib("2026-12-14", "08:59"))).toBe(0);
    expect(workingHoursBetween(wib("2026-12-14", "17:30"), wib("2026-12-15", "09:00"))).toBe(0);
    expect(workingHoursBetween(wib("2026-12-14", "18:00"), wib("2026-12-15", "10:00"))).toBe(1);
  });

  it("handles the UTC day boundary inside one WIB day (07:00 WIB = 00:00Z)", () => {
    // 2026-12-15 06:00Z = 13:00 WIB; 2026-12-14 23:00Z = 06:00 WIB on 12-15.
    expect(workingHoursBetween("2026-12-14T23:00:00Z", "2026-12-15T06:00:00Z")).toBe(4);
  });

  it("counts whole weeks as 40 hours and is antisymmetric", () => {
    const from = wib("2026-12-16", "11:15");
    const to = wib("2027-01-13", "11:15");
    expect(workingHoursBetween(from, to)).toBe(4 * 40);
    expect(workingHoursBetween(to, from)).toBe(-4 * 40);
  });

  it("agrees with a minute-by-minute count over two weeks", () => {
    const start = Date.parse(wib("2026-12-17", "13:07"));
    const end = start + 15 * 24 * 60 * 60_000 + 7 * 60_000;
    let workingMinutes = 0;
    for (let minute = start; minute < end; minute += 60_000) {
      const local = new Date(minute + 7 * 60 * 60_000);
      const weekday = local.getUTCDay();
      const hour = local.getUTCHours();
      if (weekday >= 1 && weekday <= 5 && hour >= 9 && hour < 17) {
        workingMinutes += 1;
      }
    }
    const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
    expect(workingHoursBetween(iso(start), iso(end))).toBeCloseTo(workingMinutes / 60, 10);
  });

  it("rejects a malformed instant", () => {
    expect(() => workingHoursBetween("2026-12-18 16:00", wib("2026-12-18", "17:00"))).toThrow(RangeError);
  });
});
