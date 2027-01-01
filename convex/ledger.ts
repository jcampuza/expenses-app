import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx, MutationCtx } from "./_generated/server";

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
  connection: Doc<"user_connections">,
) {
  return ctx.db.patch("user_connections", connection._id, {
    ledgerVersion: (connection.ledgerVersion ?? 0) + 1,
  });
}
