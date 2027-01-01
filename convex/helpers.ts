import { getUserExpenseRows } from "./queries";
import { Id } from "./_generated/dataModel";
import { env, type QueryCtx } from "./_generated/server";
import { dualClientId } from "../shared/workos-preview";
import { getRollout, requireDual } from "./rollout";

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
  let canCreate = true;
  let frozen = false;
  if (dualClientId(env.CONVEX_CLOUD_URL)) {
    const issuers = requireDual(env.CONVEX_CLOUD_URL);
    const rollout = await getRollout(ctx);
    frozen = rollout.frozen;
    const blocked = { identity, user: null, canCreate: false, frozen };
    if (identity.issuer === issuers.workosIssuer) {
      if (rollout.mode === "clerk") return blocked;
      const link = await ctx.db
        .query("identityLinks")
        .withIndex("by_tokenIdentifier", (q) =>
          q.eq("tokenIdentifier", identity.tokenIdentifier),
        )
        .unique();
      if (
        !link ||
        (rollout.mode === "pilot" && !rollout.pilots.includes(link.userId))
      )
        return blocked;
      const user = await ctx.db.get("users", link.userId);
      if (!user?.tokenIdentifier.startsWith(`${issuers.clerkIssuer}|`))
        return blocked;
      return { ...blocked, user };
    }
    if (identity.issuer !== issuers.clerkIssuer || rollout.mode === "workos")
      return blocked;
    canCreate =
      !frozen &&
      rollout.mode === "clerk" &&
      !(await ctx.db.query("identityLinks").first());
  }

  const user = await ctx.db
    .query("users")
    .withIndex("by_token_identifier", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
  return { identity, user, canCreate, frozen };
}

export const getMeDocument = async (
  ctx: QueryCtx,
  access: "read" | "write" = "read",
) => {
  const { user: me, frozen } = await requireAccountIdentity(ctx);
  if (access === "write" && frozen)
    throw new Error("Maintenance in progress. Please retry later.");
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
