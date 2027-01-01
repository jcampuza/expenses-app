import { v } from "convex/values";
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

export function assertNotQuarantined(expense: Doc<"expenses">) {
  if (expense.indexState === "quarantined")
    throw new Error(
      "This ledger requires review before a balance can be shown",
    );
}

// The normal path reads only the empty range for this user. During rollout
// check pending shares against their expense, ignoring orphaned share rows.
export async function pairPending(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId: Id<"users">,
) {
  const pending = ctx.db
    .query("user_expenses")
    .withIndex("by_participants", (q) =>
      q.eq("userId", userId).eq("otherUserId", undefined),
    );
  for await (const row of pending) {
    const expense = await ctx.db.get("expenses", row.expenseId);
    if (!expense) continue;
    const shares = await readShares(ctx, row.expenseId);
    if (shares.some((s) => s.userId === otherUserId)) {
      assertNotQuarantined(expense);
      return true;
    }
  }
  return false;
}

function readShares(ctx: QueryCtx, id: Id<"expenses">) {
  return ctx.db
    .query("user_expenses")
    .withIndex("by_expense", (q) => q.eq("expenseId", id))
    .take(3);
}

export async function sharesFor(ctx: QueryCtx, id: Id<"expenses">) {
  const shares = await readShares(ctx, id);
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
    for (const expense of batch) {
      if (!expense) throw new Error("Missing expense");
      const shares = await readShares(ctx, expense._id);
      const [a, b] = shares;
      if (
        shares.length !== 2 ||
        a.userId === b.userId ||
        !Number.isFinite(Date.parse(expense.date)) ||
        (expense.paidBy !== a.userId && expense.paidBy !== b.userId)
      ) {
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
