import { QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import { accumulate, balanceValue, emptyBalance, shareBalance } from "./ledger";
import {
  participantRows,
  validLedgerEntry,
  participantKey,
  LedgerReviewRequired,
  pairPending,
  publicExpense,
  publicShare,
} from "./expenseIndex";

type CheckUsersConnectionArgs = {
  connectionId: Id<"user_connections">;
  userId: Id<"users">;
};

export async function assertUsersConnection(
  convex: QueryCtx,
  { connectionId, userId }: CheckUsersConnectionArgs,
) {
  const connection = await convex.db.get("user_connections", connectionId);

  if (!connection) {
    throw new Error("Connection not found");
  }

  if (
    connection.inviterUserId !== userId &&
    connection.inviteeUserId !== userId
  ) {
    throw new Error(
      "Unauthorized: you are not a participant in this connection",
    );
  }

  return connection;
}

export async function getUsersConnections(
  convex: QueryCtx,
  userId: Id<"users">,
) {
  const [invitedByMe, invitedMe] = await Promise.all([
    // The dashboard computes complete balances; truncation would silently hide debts.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    convex.db
      .query("user_connections")
      .withIndex("by_inviter_and_invitee", (q) => q.eq("inviterUserId", userId))
      .collect(),

    // The dashboard computes complete balances; truncation would silently hide debts.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    convex.db
      .query("user_connections")
      .withIndex("by_invitee", (q) => q.eq("inviteeUserId", userId))
      .collect(),
  ]);

  return [...invitedByMe, ...invitedMe];
}

export async function getUserExpenseRows(
  convex: QueryCtx,
  userId: Id<"users">,
) {
  // Legacy history and connection teardown must include every share.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  return await convex.db
    .query("user_expenses")
    .withIndex("by_participants", (q) => q.eq("userId", userId))
    .collect();
}

export async function pairBalance(
  ctx: QueryCtx,
  connection: Doc<"user_connections">,
  userId: Id<"users">,
  pending?: ReturnType<typeof participantRows>,
) {
  const inviter = userId === connection.inviterUserId;
  if (!inviter && userId !== connection.inviteeUserId)
    throw new Error("Unauthorized");
  const otherUserId = inviter
    ? connection.inviteeUserId
    : connection.inviterUserId;
  if (await pairPending(ctx, userId, otherUserId, pending))
    throw new LedgerReviewRequired();
  const balance =
    connection.inviterBalance ?? (await verifiedBalance(ctx, connection));
  const value = balanceValue(balance);
  if (!Number.isFinite(value)) throw new LedgerReviewRequired();
  return inviter || value === 0 ? value : -value;
}

export async function verifiedBalance(
  ctx: QueryCtx,
  connection: Doc<"user_connections">,
) {
  const { inviterUserId: userId, inviteeUserId: otherUserId } = connection;
  return (await readVerifiedLedger(ctx, userId, otherUserId)).balance;
}

async function readVerifiedLedger(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId: Id<"users">,
) {
  // Cross-check both indexed share sets against canonical expenses in three
  // bounded index ranges, without one db.get per expense.
  const key = participantKey(userId, otherUserId);
  const [mine, theirs, expenses] = await Promise.all([
    participantRows(ctx, userId, otherUserId),
    participantRows(ctx, otherUserId, userId),
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    ctx.db
      .query("expenses")
      .withIndex("by_pair_instant", (q) => q.eq("pairKey", key))
      .order("desc")
      .collect(),
  ]);
  if (mine.length !== expenses.length || theirs.length !== expenses.length)
    throw new LedgerReviewRequired();
  const a = new Map(mine.map((row) => [row.expenseId, row]));
  const b = new Map(theirs.map((row) => [row.expenseId, row]));
  const entries = expenses.map((expense) => {
    const left = a.get(expense._id),
      right = b.get(expense._id);
    if (
      !left ||
      !right ||
      expense.indexState !== "ready" ||
      expense.dateMs !== Date.parse(expense.date) ||
      expense.searchText === undefined ||
      !validLedgerEntry(expense, [left, right])
    )
      throw new LedgerReviewRequired();
    return { expense, mine: left, theirs: right };
  });
  // Preserve the reconciliation order regardless of the expense display order.
  const balance = mine.reduce(
    (total, row) => accumulate(total, shareBalance(row)),
    emptyBalance,
  );
  return { balance, entries };
}

export function sharedExpenseItem(
  expense: Doc<"expenses">,
  mine: Doc<"user_expenses">,
  theirs: Doc<"user_expenses">,
) {
  return {
    expense: publicExpense(expense),
    userAExpense: publicShare(mine),
    userBExpense: publicShare(theirs),
    balance: shareBalance(mine),
  };
}

export async function getUsersSharedExpenses(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId: Id<"users">,
) {
  if (await pairPending(ctx, userId, otherUserId))
    throw new LedgerReviewRequired();
  const { entries, balance } = await readVerifiedLedger(
    ctx,
    userId,
    otherUserId,
  );
  const items = entries.map(({ expense, mine, theirs }) =>
    sharedExpenseItem(expense, mine, theirs),
  );
  return {
    items,
    totalBalance: balanceValue(balance),
  };
}
