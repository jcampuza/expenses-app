import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { pairPending, LedgerReviewRequired } from "./expenseIndex";
import { balanceValue } from "./ledger";
import { verifiedBalance } from "./queries";

// One connection per transaction. Concurrent expense writes conflict with
// this read set, so Convex retries against the new ledger before committing.
export const reconcile = internalMutation({
  args: { connectionId: v.id("user_connections"), dryRun: v.boolean() },
  handler: async (ctx, { connectionId, dryRun }) => {
    const connection = await ctx.db.get("user_connections", connectionId);
    if (!connection) throw new Error("Connection not found");
    const { inviterUserId, inviteeUserId, inviterBalance } = connection;
    if (await pairPending(ctx, inviterUserId, inviteeUserId))
      throw new LedgerReviewRequired();
    const verified = await verifiedBalance(ctx, connection);
    const matches =
      !!inviterBalance &&
      inviterBalance.count === verified.count &&
      balanceValue(inviterBalance) === balanceValue(verified);
    if (!dryRun && !matches) {
      await ctx.db.patch("user_connections", connectionId, {
        inviterBalance: verified,
      });
    }
    return {
      count: verified.count,
      status: matches
        ? "verified"
        : dryRun
          ? inviterBalance
            ? "mismatch"
            : "missing"
          : "rebuilt",
    };
  },
});
