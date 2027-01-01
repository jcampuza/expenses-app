import { QueryCtx } from "./_generated/server";
import { Doc, Id } from "./_generated/dataModel";
import {
  participantRows,
  validLedgerEntry,
  participantKey,
  LedgerReviewRequired,
  assertNotQuarantined,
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
    // TODO: paginate connections alongside a server-maintained balance aggregate.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    convex.db
      .query("user_connections")
      .withIndex("by_inviter_and_invitee", (q) => q.eq("inviterUserId", userId))
      .collect(),

    // The dashboard computes complete balances; truncation would silently hide debts.
    // TODO: paginate connections alongside a server-maintained balance aggregate.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    convex.db
      .query("user_connections")
      .withIndex("by_invitee", (q) => q.eq("inviteeUserId", userId))
      .collect(),
  ]);

  return [...invitedByMe, ...invitedMe];
}

// --- 2. Get shared expenses between two users, with balance calculation ---
type GetUsersSharedExpensesArgs = {
  userIdA: Id<"users">;
  userIdB: Id<"users">;
};

export async function getUserExpenseRows(
  convex: QueryCtx,
  userId: Id<"users">,
) {
  // Exact balances require all ledger rows until a maintained aggregate replaces this scan.
  // eslint-disable-next-line @convex-dev/no-collect-in-query
  return await convex.db
    .query("user_expenses")
    .withIndex("by_participants", (q) => q.eq("userId", userId))
    .collect();
}

// Compensate for floating-point error before formatting fractional-cent splits.
// Both views must sum the same amounts even when their display order differs.
export function sumBalances(amounts: Iterable<number>) {
  let total = 0;
  let correction = 0;
  for (const amount of amounts) {
    const next = total + amount;
    correction +=
      Math.abs(total) >= Math.abs(amount)
        ? total - next + amount
        : amount - next + total;
    total = next;
  }
  return total + correction;
}

export async function pairBalance(
  ctx: QueryCtx,
  userId: Id<"users">,
  otherUserId: Id<"users">,
  pending?: ReturnType<typeof participantRows>,
) {
  if (await pairPending(ctx, userId, otherUserId, pending)) {
    // Keep already-deployed clients accurate during the one-time migration.
    return (
      await getUsersSharedExpenses(ctx, {
        userIdA: userId,
        userIdB: otherUserId,
      })
    ).totalBalance;
  }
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
      .collect(),
  ]);
  if (mine.length !== expenses.length || theirs.length !== expenses.length)
    throw new LedgerReviewRequired();
  const a = new Map(mine.map((row) => [row.expenseId, row]));
  const b = new Map(theirs.map((row) => [row.expenseId, row]));
  for (const expense of expenses) {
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
  }
  return sumBalances(mine.map((row) => row.amountPaid - row.amountOwed));
}

export async function findConnectionBetweenUsers(
  convex: QueryCtx,
  userIdA: Id<"users">,
  userIdB: Id<"users">,
) {
  const [forward, reverse] = await Promise.all([
    convex.db
      .query("user_connections")
      .withIndex("by_inviter_and_invitee", (q) =>
        q.eq("inviterUserId", userIdA).eq("inviteeUserId", userIdB),
      )
      .unique(),
    convex.db
      .query("user_connections")
      .withIndex("by_inviter_and_invitee", (q) =>
        q.eq("inviterUserId", userIdB).eq("inviteeUserId", userIdA),
      )
      .unique(),
  ]);

  return forward ?? reverse;
}

export async function getUsersSharedExpenses(
  convex: QueryCtx,
  { userIdA, userIdB }: GetUsersSharedExpensesArgs,
) {
  const [userAExpenses, userBExpenses] = await Promise.all([
    getUserExpenseRows(convex, userIdA),
    getUserExpenseRows(convex, userIdB),
  ]);

  const userAExpenseMap = new Map(userAExpenses.map((e) => [e.expenseId, e]));
  const userBExpenseMap = new Map(userBExpenses.map((e) => [e.expenseId, e]));

  const sharedExpenseIds = Array.from(userAExpenseMap.keys()).filter((id) =>
    userBExpenseMap.has(id),
  );

  // Get the actual expense documents for shared expenses
  const expenses = await Promise.all(
    sharedExpenseIds.map((id) => convex.db.get("expenses", id)),
  );

  const validExpenses = expenses.filter(
    (expense): expense is Doc<"expenses"> => expense !== null,
  );

  const shared: Array<{
    expense: Doc<"expenses">;
    userAExpense: Doc<"user_expenses">;
    userBExpense: Doc<"user_expenses">;
    userABalance: number;
    userBBalance: number;
  }> = [];

  for (const expense of validExpenses) {
    assertNotQuarantined(expense);
    const userAExpense = userAExpenseMap.get(expense._id);
    const userBExpense = userBExpenseMap.get(expense._id);

    if (!userAExpense || !userBExpense) continue;
    if (!validLedgerEntry(expense, [userAExpense, userBExpense]))
      throw new LedgerReviewRequired();

    // Calculate net balance for each user (what they paid minus what they owe)
    const userABalance = userAExpense.amountPaid - userAExpense.amountOwed;
    const userBBalance = userBExpense.amountPaid - userBExpense.amountOwed;

    shared.push({
      expense,
      userAExpense,
      userBExpense,
      userABalance,
      userBBalance,
    });
  }

  // Sort shared expenses by date in descending order (latest first)
  shared.sort((a, b) => {
    const dateA = new Date(a.expense.date);
    const dateB = new Date(b.expense.date);
    return (
      dateB.getTime() - dateA.getTime() ||
      b.expense._creationTime - a.expense._creationTime
    );
  });

  // Calculate total balance: positive means userA is owed money, negative means userA owes money
  const totalBalance = sumBalances(shared.map((item) => item.userABalance));

  return {
    items: shared.map((item) => ({
      expense: publicExpense(item.expense),
      userAExpense: publicShare(item.userAExpense),
      userBExpense: publicShare(item.userBExpense),
      balance: item.userABalance, // How much userA is owed/owes for this expense
    })),
    totalBalance,
  };
}
