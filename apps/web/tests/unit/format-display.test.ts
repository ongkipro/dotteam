import { describe, expect, it } from "vitest";
import { formatCalendarDate, formatWibInstant, formatWibInstantWithSeconds } from "../../src/app/lib/format";

// `ui.format` (TASK-055): one `en` calendar-date format with no day shift and
// one WIB instant format, `Intl` only.

describe("formatCalendarDate", () => {
  it("formats a calendar date as en medium date", () => {
    expect(formatCalendarDate("2027-01-11")).toBe("Jan 11, 2027");
    expect(formatCalendarDate("2027-04-30")).toBe("Apr 30, 2027");
  });

  it("keeps the calendar day of a date-only deadline at the edges of the day and year", () => {
    expect(formatCalendarDate("2027-01-01")).toBe("Jan 1, 2027");
    expect(formatCalendarDate("2027-12-31")).toBe("Dec 31, 2027");
    expect(formatCalendarDate("2028-02-29")).toBe("Feb 29, 2028");
  });

  it("does not depend on the process timezone", () => {
    const original = process.env.TZ;
    try {
      // Far east and far west of UTC: a local-midnight parse would shift the day here.
      for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Asia/Jakarta"]) {
        process.env.TZ = zone;
        expect(formatCalendarDate("2027-01-11"), zone).toBe("Jan 11, 2027");
      }
    } finally {
      process.env.TZ = original;
    }
  });

  it("rejects an impossible or non-calendar value instead of rolling it over", () => {
    for (const value of ["2027-02-30", "2027-13-01", "2027-1-11", "2027-01-11T00:00:00Z", ""]) {
      expect(() => formatCalendarDate(value), value).toThrow(RangeError);
    }
  });
});

describe("formatWibInstant", () => {
  it("shows a UTC instant in Asia/Jakarta (UTC+07:00) with the zone named", () => {
    expect(formatWibInstant("2027-01-11T02:30:00Z")).toBe("Jan 11, 2027, 09:30 WIB");
  });

  it("moves an instant after 17:00 UTC to the next WIB day and uses a 24-hour clock", () => {
    expect(formatWibInstant("2027-01-11T17:05:00Z")).toBe("Jan 12, 2027, 00:05 WIB");
    expect(formatWibInstant("2027-12-31T16:59:00Z")).toBe("Dec 31, 2027, 23:59 WIB");
  });

  it("rejects a value that is not a UTC instant", () => {
    for (const value of ["2027-01-11", "2027-01-11T02:30:00+07:00", "not a date", "2027-02-30T00:00:00Z"]) {
      expect(() => formatWibInstant(value), value).toThrow(RangeError);
    }
  });
});

describe("formatWibInstantWithSeconds", () => {
  it("shows the seconds of a UTC instant in Asia/Jakarta on a 24-hour clock", () => {
    expect(formatWibInstantWithSeconds("2027-01-11T02:30:05Z")).toBe("Jan 11, 2027, 09:30:05 WIB");
    expect(formatWibInstantWithSeconds("2027-01-11T17:05:59Z")).toBe("Jan 12, 2027, 00:05:59 WIB");
  });

  it("tells apart two instants that formatWibInstant shows alike", () => {
    const [first, second] = ["2027-01-11T02:30:05Z", "2027-01-11T02:30:06Z"] as const;
    expect(formatWibInstant(first)).toBe(formatWibInstant(second));
    expect(formatWibInstantWithSeconds(first)).not.toBe(formatWibInstantWithSeconds(second));
  });

  it("rejects a value that is not a UTC instant", () => {
    for (const value of ["2027-01-11", "2027-01-11T02:30:00+07:00", "not a date", "2027-02-30T00:00:00Z"]) {
      expect(() => formatWibInstantWithSeconds(value), value).toThrow(RangeError);
    }
  });
});
