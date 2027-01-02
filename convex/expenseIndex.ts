import { v } from "convex/values";
import { findConnectionBetweenUsers, markLedgerChanged } from "./ledger";
import { calculateExpenseAmounts } from "../shared/expenseAmounts";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type QueryCtx } from "./_generated/server";

export function participantKey(a: Id<"users">, b: Id<"users">) {
  return [a, b].sort().join(":");
}

export function indexFields(
  expense: Pick<Doc<"expenses">, "name" | "category" | "date">,
  a: Id<"users">,
  b: Id<"users">,
) {
  const dateMs = Date.parse(expense.date);
  if (!Number.isFinite(dateMs)) throw new Error("Invalid expense date");
  return {
    indexState: "ready" as const,
    dateMs,
    pairKey: participantKey(a, b),
    searchText: [expense.name, expense.category].filter(Boolean).join(" "),
  };
}

export function publicExpense({
  pairKey: _key,
  searchText: _text,
  dateMs: _date,
  indexState: _state,
  ...expense
}: Doc<"expenses">) {
  return expense;
}

export function publicShare({
  otherUserId: _other,
  ...share
}: Doc<"user_expenses">) {
  return share;
}

export class LedgerReviewRequired extends Error {
  constructor() {
    super("This ledger requires review before a balance can be shown");
  }
}

export function assertNotQuarantined(expense: Doc<"expenses">) {
  if (expense.indexState === "quarantined") throw new LedgerReviewRequired();
}

export function validLedgerEntry(
  expense: Doc<"expenses">,
  shares: Doc<"user_expenses">[],
) {
  if (
    shares.length !== 2 ||
    shares[0].userId === shares[1].userId ||
    !shares.some((row) => row.userId === expense.paidBy) ||
    !Number.isFinite(expense.totalCost) ||
    expense.totalCost < 0 ||
    !Number.isFinite(Date.parse(expense.date))
  )
    return false;
  const split =
    expense.splitEqually ?? shares.every((row) => row.amountOwed > 0);
  return shares.every((row) => {
    const expected = calculateExpenseAmounts(
      expense.totalCost,
      split,
      row.userId === expense.paidBy,
    );
    return (
      row.amountPaid === expected.amountPaid &&
      row.amountOwed === expected.amountOwed
    );
  });
}

export function participantRows(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId?: Id<"users">,
) {
  // Exact pair totals and the migration check must not truncate share rows.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  return ctx.db
    .query("user_expenses")
    .withIndex("by_participants", (q) =>
      q.eq("userId", userId).eq("otherUserId", otherUserId),
    )
    .collect();
}

// Intersect pending ranges before fetching an expense. In steady state both
// ranges are empty. Dashboards reuse the caller's range across connections.
export async function pairPending(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId: Id<"users">,
  mine = participantRows(ctx, userId),
) {
  const [a, b] = await Promise.all([mine, participantRows(ctx, otherUserId)]);
  if (!a.length && !b.length) return false;
  const pendingA = new Set(a.map((row) => row.expenseId));
  const pendingB = new Set(b.map((row) => row.expenseId));
  for (const id of pendingA) {
    if (!pendingB.has(id)) continue;
    const expense = await ctx.db.get("expenses", id);
    if (!expense) continue;
    assertNotQuarantined(expense);
    if (expense.indexState === "ready") throw new LedgerReviewRequired();
    return true;
  }
  // A partial import can leave only one side linked.
  if (
    (a.length &&
      (await participantRows(ctx, otherUserId, userId)).some((row) =>
        pendingA.has(row.expenseId),
      )) ||
    (b.length &&
      (await participantRows(ctx, userId, otherUserId)).some((row) =>
        pendingB.has(row.expenseId),
      ))
  )
    throw new LedgerReviewRequired();
  return false;
}

function readShares(ctx: QueryCtx, id: Id<"expenses">) {
  return ctx.db
    .query("user_expenses")
    .withIndex("by_expense", (q) => q.eq("expenseId", id));
}

export async function sharesFor(ctx: QueryCtx, id: Id<"expenses">) {
  const shares = await readShares(ctx, id).take(3);
  if (shares.length !== 2 || shares[0].userId === shares[1].userId)
    throw new Error("Expected two distinct participants");
  return shares;
}

// Each batch leaves the pending range, including invalid records. Retrying
// quarantined records is explicit so they cannot starve the rest of the ledger.
export const backfill = internalMutation({
  args: { dryRun: v.boolean(), retryId: v.optional(v.id("expenses")) },
  handler: async (ctx, { dryRun, retryId }) => {
    const batchSize = 50;
    const rows = retryId
      ? [await ctx.db.get("expenses", retryId)]
      : await ctx.db
          .query("expenses")
          .withIndex("by_index_state", (q) => q.eq("indexState", undefined))
          .take(batchSize + 1);
    const batch = rows.slice(0, batchSize);
    const invalid: Id<"expenses">[] = [];
    const touched = new Set<string>();
    const invalidate = async (a: Id<"users">, b: Id<"users">) => {
      const key = participantKey(a, b);
      if (touched.has(key)) return;
      const connection = await findConnectionBetweenUsers(ctx, a, b);
      if (connection) await markLedgerChanged(ctx, connection, "invalidate");
      touched.add(key);
    };
    for (const expense of batch) {
      if (!expense) throw new Error("Missing expense");
      // Quarantine must remove every stale participant link, including the
      // fourth and later rows of a malformed import.
      const shares = await readShares(ctx, expense._id).collect();
      const [a, b] = shares;
      if (!dryRun) {
        // A targeted repair may change the pair or remove all indexed links.
        if (expense.pairKey) {
          const [left, right] = expense.pairKey.split(":");
          const x = ctx.db.normalizeId("users", left);
          const y = right && ctx.db.normalizeId("users", right);
          if (x && y) await invalidate(x, y);
        }
        for (const share of shares)
          if (share.otherUserId)
            await invalidate(share.userId, share.otherUserId);
      }
      if (!validLedgerEntry(expense, shares)) {
        invalid.push(expense._id);
        if (!dryRun) {
          await ctx.db.patch("expenses", expense._id, {
            indexState: "quarantined",
            pairKey: undefined,
            searchText: undefined,
            dateMs: undefined,
          });
          for (const share of shares)
            await ctx.db.patch("user_expenses", share._id, {
              otherUserId: undefined,
            });
        }
        continue;
      }
      if (!dryRun) {
        await invalidate(a.userId, b.userId);
        await ctx.db.patch("user_expenses", a._id, { otherUserId: b.userId });
        await ctx.db.patch("user_expenses", b._id, { otherUserId: a.userId });
        await ctx.db.patch(
          "expenses",
          expense._id,
          indexFields(expense, a.userId, b.userId),
        );
      }
    }
    return { count: batch.length, more: rows.length > batchSize, invalid };
  },
});
