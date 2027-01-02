import { getUserExpenseRows } from "./queries";
import { publicExpense } from "./expenseIndex";
import { Id } from "./_generated/dataModel";
import { type QueryCtx } from "./_generated/server";

export const requireIdentity = async (
  ctx: QueryCtx,
  message = "Not authenticated",
) => {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) {
    throw new Error(message);
  }
  return identity;
};

export async function requireAccountIdentity(ctx: QueryCtx) {
  const identity = await requireIdentity(ctx);
  const user = await findAccount(ctx, identity.tokenIdentifier);
  return { identity, user };
}

export function findAccount(ctx: QueryCtx, tokenIdentifier: string) {
  return ctx.db
    .query("users")
    .withIndex("by_token_identifier", (q) =>
      q.eq("tokenIdentifier", tokenIdentifier),
    )
    .unique();
}

export const getMeDocument = async (ctx: QueryCtx) => {
  const { user: me } = await requireAccountIdentity(ctx);
  if (!me) {
    throw new Error("User not found");
  }

  return me;
};

export const getExpensesByUserId = async (
  ctx: QueryCtx,
  userId: Id<"users">,
) => {
  const userExpenses = await getUserExpenseRows(ctx, userId);
  // Preserve the legacy by_user creation order across counterparties.
  userExpenses.sort((a, b) => a._creationTime - b._creationTime);

  const expenses = await Promise.all(
    userExpenses.map(async (ue) => {
      const expense = await ctx.db.get("expenses", ue.expenseId);
      return expense && publicExpense(expense);
    }),
  );

  return expenses;
};
