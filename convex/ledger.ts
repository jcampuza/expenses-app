import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx, MutationCtx } from "./_generated/server";
import { calculateExpenseAmounts } from "../shared/expenseAmounts";

type Connection = Doc<"user_connections">;
type Balance = NonNullable<Connection["inviterBalance"]>;
export const emptyBalance: Balance = { total: 0, correction: 0, count: 0 };

// Persist the compensation too: rounding each incremental total can lose
// fractional cents that matter after subsequent edits and cancellations.
export function accumulate(
  balance: Balance,
  amount: number,
  change: 1 | -1 = 1,
): Balance {
  const { total, correction, count } = balance;
  const next = total + amount;
  const error =
    Math.abs(total) >= Math.abs(amount)
      ? total - next + amount
      : amount - next + total;
  if (count + change < 0 || !Number.isFinite(next + (correction + error)))
    throw new Error("Invalid ledger total");
  return count + change === 0
    ? emptyBalance
    : { total: next, correction: correction + error, count: count + change };
}

export function shareBalance(
  share: Pick<Doc<"user_expenses">, "amountPaid" | "amountOwed">,
) {
  return share.amountPaid - share.amountOwed;
}

export function balanceValue(balance: Balance) {
  return balance.total + balance.correction;
}

export async function findConnectionBetweenUsers(
  ctx: QueryCtx,
  userIdA: Id<"users">,
  userIdB: Id<"users">,
) {
  const lookup = (a: Id<"users">, b: Id<"users">) =>
    ctx.db
      .query("user_connections")
      .withIndex("by_inviter_and_invitee", (q) =>
        q.eq("inviterUserId", a).eq("inviteeUserId", b),
      )
      .unique();
  const [forward, reverse] = await Promise.all([
    lookup(userIdA, userIdB),
    lookup(userIdB, userIdA),
  ]);
  return forward ?? reverse;
}

export function markLedgerChanged(
  ctx: MutationCtx,
  connection: Connection,
  change:
    | "invalidate"
    | {
        previous?: Doc<"user_expenses">[];
        next?: Pick<Doc<"expenses">, "totalCost" | "paidBy"> & {
          splitEqually: boolean;
        };
      },
) {
  let balance = connection.inviterBalance;
  // Legacy imports may still have unlinked shares that never contributed
  // to a saved total. Recompute from the ledger until reconciliation.
  if (
    change === "invalidate" ||
    change.previous?.some((row) => !row.otherUserId)
  )
    balance = undefined;
  else if (balance) {
    if (change.previous) {
      const prior = change.previous.find(
        (row) => row.userId === connection.inviterUserId,
      );
      if (!prior || prior.otherUserId !== connection.inviteeUserId)
        throw new Error("Invalid previous ledger share");
      balance = accumulate(balance, -shareBalance(prior), -1);
    }
    if (change.next) {
      const { totalCost, splitEqually, paidBy } = change.next;
      balance = accumulate(
        balance,
        shareBalance(
          calculateExpenseAmounts(
            totalCost,
            splitEqually,
            paidBy === connection.inviterUserId,
          ),
        ),
      );
    }
  }
  return ctx.db.patch("user_connections", connection._id, {
    ledgerVersion: (connection.ledgerVersion ?? 0) + 1,
    inviterBalance: balance,
  });
}
