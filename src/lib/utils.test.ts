import { describe, expect, it } from "bun:test";
import { formatDollars, parseExpenseDate } from "./utils";

describe("formatDollars", () => {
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
