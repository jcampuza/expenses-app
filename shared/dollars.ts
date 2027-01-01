// Round only for display, after summing the unrounded ledger entries.
const cents = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  useGrouping: false,
});

export function displayedDollars(amount: number) {
  // Binary arithmetic can put an exact half-cent one ULP below the tie
  // (13 + 5.01 / 2). Snap only values indistinguishable from that boundary.
  const halfCent = Math.round(amount * 200) / 200;
  const atBoundary =
    Math.abs(halfCent - amount) <= Math.abs(amount) * Number.EPSILON;
  const rounded = Number(cents.format(atBoundary ? halfCent : amount));
  return rounded === 0 ? 0 : rounded;
}
