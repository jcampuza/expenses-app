import { getUserExpenseRows } from "./queries";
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
  const user = await ctx.db
    .query("users")
    .withIndex("by_token_identifier", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
  return { identity, user };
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

  const expenses = await Promise.all(
    userExpenses.map(async (ue) => {
      const expense = await ctx.db.get("expenses", ue.expenseId);
      return expense;
    }),
  );

  return expenses;
};
