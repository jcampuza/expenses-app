import { expect, test } from "vitest";
import { accumulate, balanceValue, emptyBalance } from "./ledger";

test("fractional-cent totals agree in both orders and for both participants", () => {
  const sumBalances = (amounts: number[]) =>
    balanceValue(
      amounts.reduce(
        (balance, amount) => accumulate(balance, amount),
        emptyBalance,
      ),
    );
  for (const sign of [1, -1]) {
    const amounts = [100, 29.105, -100].map((n) => n * sign);
    expect(sumBalances(amounts)).toBe(sign * 29.105);
    expect(sumBalances(amounts.reverse())).toBe(sign * 29.105);
  }
});
