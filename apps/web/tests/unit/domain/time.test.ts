import {
  WIB_OFFSET_MINUTES,
  WIB_TIME_ZONE,
  addCalendarDays,
  addDays,
  calendarDaysBetween,
  hoursBetween,
  isCalendarDate,
  isInstant,
  toWibCalendarDate,
  wibEndOfDay,
  wibStartOfDay,
} from "@dotteam/shared";
import { describe, expect, it } from "vitest";

describe("WIB time rules (DEC-013, DEC-032)", () => {
  it("uses Asia/Jakarta at a fixed +07:00", () => {
    expect(WIB_TIME_ZONE).toBe("Asia/Jakarta");
    expect(WIB_OFFSET_MINUTES).toBe(420);
  });

  it("maps instants to WIB calendar dates across the UTC day boundary", () => {
    expect(toWibCalendarDate("2026-12-18T16:59:59Z")).toBe("2026-12-18");
    expect(toWibCalendarDate("2026-12-18T17:00:00Z")).toBe("2026-12-19");
    expect(toWibCalendarDate("2026-12-31T17:00:00Z")).toBe("2027-01-01");
  });

  it("Intl conversion agrees with fixed +07:00 arithmetic", () => {
    for (const date of ["2026-01-01", "2026-06-30", "2026-12-19", "2028-02-29"]) {
      const start = wibStartOfDay(date);
      expect(toWibCalendarDate(start)).toBe(date);
      expect(toWibCalendarDate(addDays(start, 1))).toBe(addCalendarDays(date, 1));
      expect(toWibCalendarDate(new Date(Date.parse(start) - 1000).toISOString())).toBe(addCalendarDays(date, -1));
    }
    expect(wibStartOfDay("2026-12-19")).toBe("2026-12-18T17:00:00Z");
  });

  it("ends a WIB day where the next one starts, also on the last date there is", () => {
    for (const date of ["0100-01-01", "2026-02-28", "2026-12-31", "2028-02-29", "9999-12-30"]) {
      expect(wibEndOfDay(date)).toBe(wibStartOfDay(addCalendarDays(date, 1)));
    }
    expect(wibEndOfDay("2026-12-19")).toBe("2026-12-19T17:00:00Z");
    expect(wibEndOfDay("0100-01-01")).toBe("0100-01-01T17:00:00Z");
    expect(wibEndOfDay("9999-12-31")).toBe("9999-12-31T17:00:00Z");
    // Years before 0100 are no calendar dates here, so no schema lets one through.
    expect(isCalendarDate("0001-01-01")).toBe(false);
    expect(() => wibEndOfDay("0001-01-01")).toThrow(RangeError);
  });

  it("counts calendar days and hours", () => {
    expect(calendarDaysBetween("2026-12-12", "2026-12-19")).toBe(7);
    expect(calendarDaysBetween("2026-12-19", "2026-12-12")).toBe(-7);
    expect(calendarDaysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(hoursBetween("2026-12-17T03:00:00Z", "2026-12-19T03:00:00Z")).toBe(48);
  });

  it("validates instants and calendar dates", () => {
    expect(isInstant("2026-12-19T03:00:00Z")).toBe(true);
    expect(isInstant("2026-12-19 03:00:00")).toBe(false);
    expect(isInstant("2026-12-19T10:00:00+07:00")).toBe(false);
    expect(isCalendarDate("2026-02-29")).toBe(false);
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2026-13-01")).toBe(false);
    expect(() => toWibCalendarDate("not-a-date")).toThrow(RangeError);
    expect(() => calendarDaysBetween("2026-02-30", "2026-03-01")).toThrow(RangeError);
  });

  it("rejects instants that Date.parse would roll over (review R3 finding 4)", () => {
    for (const value of [
      "2026-02-30T10:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-02-29T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-12-19T24:00:00Z",
      "2026-12-19T23:60:00Z",
      "2026-12-19T23:59:60Z",
    ]) {
      expect(isInstant(value)).toBe(false);
      expect(() => hoursBetween(value, "2026-12-19T03:00:00Z")).toThrow(RangeError);
    }
    expect(isInstant("2028-02-29T23:59:59Z")).toBe(true);
    expect(isInstant("2026-12-19T03:00:00.123Z")).toBe(true);
    expect(isInstant("2026-12-31T23:59:59Z")).toBe(true);
  });
});
