import { describe, expect, it } from "bun:test";
import { formatDollars, parseExpenseDate } from "./utils";
import { displayedDollars } from "../../shared/dollars";

describe("formatDollars", () => {
  it("treats fractional-cent residue as settled while retaining half cents until display", () => {
    const residue = 0.005 + 0.01 - 0.015;
    expect(displayedDollars(residue)).toBe(0);
    expect(formatDollars(-residue)).toBe("$0.00");
    expect(displayedDollars(-5.005)).toBe(-5.01);
    expect(displayedDollars(-(13 + 5.01 / 2))).toBe(-15.51);
    expect(displayedDollars(15.5049999)).toBe(15.5);
    expect(formatDollars(5.005 + 5.005)).toBe("$10.01");
  });
  it("formats USD amounts consistently", () => {
    expect(formatDollars(0)).toBe("$0.00");
    expect(formatDollars(1234.5)).toBe("$1,234.50");
    expect(formatDollars(-12.345)).toBe("-$12.35");
  });
});

describe("parseExpenseDate", () => {
  it("parses date-only values as local calendar dates", () => {
    const date = parseExpenseDate("2024-02-29");
    expect(date.getFullYear()).toBe(2024);
    expect(date.getMonth()).toBe(1);
    expect(date.getDate()).toBe(29);
    expect(date.getHours()).toBe(0);
    expect(date.getMinutes()).toBe(0);
    expect(date.getSeconds()).toBe(0);
    expect(date.getMilliseconds()).toBe(0);
  });

  it("preserves timestamp handling", () => {
    const timestamp = "2024-02-29T23:45:12.345Z";
    expect(parseExpenseDate(timestamp).getTime()).toBe(
      new Date(timestamp).getTime(),
    );
  });

  it("preserves timestamps with explicit offsets", () => {
    const timestamp = "2024-02-29T23:45:12+05:30";
    expect(parseExpenseDate(timestamp).getTime()).toBe(
      new Date(timestamp).getTime(),
    );
  });
});
