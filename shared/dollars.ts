// Round only for display, after summing the unrounded ledger entries.
const cents = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  useGrouping: false,
});

export function displayedDollars(amount: number) {
  const rounded = Number(cents.format(amount));
  return rounded === 0 ? 0 : rounded;
}
