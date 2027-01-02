// Preserve fractional cents in the ledger. Round only for display.
export function calculateExpenseAmounts(
  totalCost: number,
  splitEqually: boolean,
  isPayer: boolean,
) {
  return {
    amountPaid: isPayer ? totalCost : 0,
    amountOwed: splitEqually ? totalCost / 2 : isPayer ? 0 : totalCost,
  };
}
