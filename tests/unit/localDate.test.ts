import { describe, expect, it } from "vitest";
import {
  firstDayOfLocalMonthIso,
  localDaysAgoIso,
  toLocalDateIso,
} from "@/lib/date/localDate";

describe("local date helpers", () => {
  it("formats the local calendar date instead of the UTC date", () => {
    const localDate = new Date(2026, 11, 23, 0, 15, 0);
    expect(toLocalDateIso(localDate)).toBe("2026-12-23");
  });

  it("computes days ago across month/year boundaries using local time", () => {
    expect(localDaysAgoIso(6, new Date(2026, 0, 3, 10, 0))).toBe("2025-12-28");
    expect(localDaysAgoIso(0, new Date(2026, 5, 15, 23, 59))).toBe("2026-06-15");
  });

  it("returns the first day of the local month", () => {
    expect(firstDayOfLocalMonthIso(new Date(2026, 1, 28, 18, 0))).toBe(
      "2026-02-01"
    );
  });
});
