import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type QueryCtx } from "./_generated/server";

export function participantKey(a: Id<"users">, b: Id<"users">) {
  return [a, b].sort().join(":");
}

export function indexFields(
  expense: Pick<Doc<"expenses">, "name" | "category">,
  a: Id<"users">,
  b: Id<"users">,
) {
  return {
    pairKey: participantKey(a, b),
    searchText: [expense.name, expense.category].filter(Boolean).join(" "),
  };
}

export function publicExpense({
  pairKey: _key,
  searchText: _text,
  ...expense
}: Doc<"expenses">) {
  return expense;
}

export function unindexed(ctx: QueryCtx) {
  return ctx.db
    .query("expenses")
    .withIndex("by_pair_date", (q) => q.eq("pairKey", undefined));
}

export async function sharesFor(ctx: QueryCtx, id: Id<"expenses">) {
  const shares = await ctx.db
    .query("user_expenses")
    .withIndex("by_expense", (q) => q.eq("expenseId", id))
    .take(3);
  if (shares.length !== 2 || shares[0].userId === shares[1].userId)
    throw new Error("Expected two distinct participants");
  return shares;
}

// Each successful batch removes itself from the missing-key range. Safe to resume.
export const backfill = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (ctx, { dryRun }) => {
    const batchSize = 50;
    const rows = await unindexed(ctx).take(batchSize + 1);
    const batch = rows.slice(0, batchSize);
    for (const expense of batch) {
      const [a, b] = await sharesFor(ctx, expense._id);
      if (expense.paidBy !== a.userId && expense.paidBy !== b.userId)
        throw new Error("Payer is not a participant");
      if (!dryRun)
        await ctx.db.patch(
          "expenses",
          expense._id,
          indexFields(expense, a.userId, b.userId),
        );
    }
    return { count: batch.length, more: rows.length > batchSize };
  },
});
