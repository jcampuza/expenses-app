import { query, mutation, type QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import {
  assertUsersConnection,
  getUsersSharedExpenses,
  pairBalance,
} from "./queries";
import { findConnectionBetweenUsers, markLedgerChanged } from "./ledger";
import { getMeDocument, getExpensesByUserId } from "./helpers";
import { paginationOptsValidator } from "convex/server";
import { calculateExpenseAmounts } from "../shared/expenseAmounts";
import {
  expenseSearchLimit,
  maxExpensePageSize,
} from "../shared/expenseSearch";
import {
  indexFields,
  participantKey,
  publicExpense,
  sharesFor,
  validLedgerEntry,
  LedgerReviewRequired,
  pairPending,
  publicShare,
} from "./expenseIndex";

// Validator for updating an expense
const updateExpenseValidator = v.object({
  id: v.id("expenses"),
  name: v.optional(v.string()),
  date: v.optional(v.string()), // ISO string
  totalCost: v.optional(v.number()),
  currency: v.optional(v.string()),
  category: v.optional(v.string()),

  connectionId: v.id("user_connections"),
  paidBy: v.id("users"),
  splitEqually: v.boolean(),
});

// Get all expenses where the current user is either the owner or a participant
export const getMyExpenses = query({
  args: {},
  handler: async (ctx) => {
    const me = await getMeDocument(ctx);
    const expenses = await getExpensesByUserId(ctx, me._id);

    return { expenses };
  },
});

async function requireParticipants(
  ctx: QueryCtx,
  connectionId: Id<"user_connections">,
) {
  const { _id: userId } = await getMeDocument(ctx);
  const connection = await assertUsersConnection(ctx, { connectionId, userId });
  const otherUserId =
    connection.inviterUserId === userId
      ? connection.inviteeUserId
      : connection.inviterUserId;
  return { userId, otherUserId, connection };
}

// The header always uses the entire ledger, independent of search and page.
export const getSharedSummary = query({
  args: { connectionId: v.id("user_connections") },
  handler: async (ctx, { connectionId }) => {
    const { userId, otherUserId, connection } = await requireParticipants(
      ctx,
      connectionId,
    );
    const [other, totalBalance] = await Promise.all([
      ctx.db.get("users", otherUserId),
      pairBalance(ctx, connection, userId),
    ]);
    if (!other) throw new Error("Other user not found");
    return {
      user: { _id: other._id, name: other.name },
      totalBalance,
      ledgerVersion: connection.ledgerVersion ?? 0,
    };
  },
});

export const searchSharedExpenses = query({
  args: {
    connectionId: v.id("user_connections"),
    search: v.string(),
    payer: v.union(v.literal("mine"), v.literal("theirs"), v.literal("all")),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { connectionId, search, payer, paginationOpts }) => {
    const { userId, otherUserId, connection } = await requireParticipants(
      ctx,
      connectionId,
    );
    const { cursor, numItems } = paginationOpts;
    const ledgerVersion = connection.ledgerVersion ?? 0;
    if (
      !Number.isInteger(numItems) ||
      numItems < 1 ||
      numItems > maxExpensePageSize
    )
      throw new Error("Invalid page size");
    if (search.length > expenseSearchLimit) throw new Error("Search too long");
    const pairKey = participantKey(userId, otherUserId);
    const paidBy =
      payer === "mine" ? userId : payer === "theirs" ? otherUserId : undefined;
    // Never show a partial history while the migration is running.
    const indexing = await pairPending(ctx, userId, otherUserId);
    // Mirror Convex's tokenizer and stay within its 16-term limit.
    const terms = (search.match(/[\p{Alphabetic}\p{N}]+/gu) ?? [])
      .slice(0, 16)
      .map((term) => Array.from(term).slice(0, 32).join(""));
    if (indexing || (search.trim() && !terms.length))
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        indexing,
        ledgerVersion,
      };
    const expenses = ctx.db.query("expenses");
    const query = terms.length
      ? expenses.withSearchIndex("search_expenses", (q) => {
          const scoped = q
            .search("searchText", terms.join(" "))
            .eq("pairKey", pairKey);
          return paidBy ? scoped.eq("paidBy", paidBy) : scoped;
        })
      : paidBy
        ? expenses
            .withIndex("by_pair_payer_instant", (q) =>
              q.eq("pairKey", pairKey).eq("paidBy", paidBy),
            )
            .order("desc")
        : expenses
            .withIndex("by_pair_instant", (q) => q.eq("pairKey", pairKey))
            .order("desc");
    // Don't forward caller-controlled endCursor or read limits.
    const result = await query.paginate({ cursor, numItems });
    // A required split can contain an incomplete page. Let the existing
    // error boundary offer a restart instead of advancing past missing rows.
    if (result.pageStatus === "SplitRequired")
      throw new Error("Expense page incomplete; narrow the search and retry");
    const page = await Promise.all(
      result.page.map(async (expense) => {
        const [a, b] = await sharesFor(ctx, expense._id);
        if (
          expense.indexState !== "ready" ||
          !validLedgerEntry(expense, [a, b]) ||
          a.otherUserId !== b.userId ||
          b.otherUserId !== a.userId
        )
          throw new LedgerReviewRequired();
        const [userAExpense, userBExpense] =
          a.userId === userId ? [a, b] : [b, a];
        if (
          userAExpense.userId !== userId ||
          userBExpense.userId !== otherUserId
        )
          throw new Error("Expense does not belong to this connection");
        return {
          expense: publicExpense(expense),
          userAExpense: publicShare(userAExpense),
          userBExpense: publicShare(userBExpense),
          balance: userAExpense.amountPaid - userAExpense.amountOwed,
        };
      }),
    );
    return { ...result, page, indexing, ledgerVersion };
  },
});

// Retained for previously deployed clients during the migration.
export const getSharedExpenses = query({
  args: { connectionId: v.id("user_connections") },
  handler: async (ctx, args) => {
    const { userId, otherUserId } = await requireParticipants(
      ctx,
      args.connectionId,
    );
    const otherUser = await ctx.db.get("users", otherUserId);

    if (!otherUser) {
      throw new Error("Other user not found");
    }

    const sharedExpenses = await getUsersSharedExpenses(ctx, {
      userIdA: userId,
      userIdB: otherUserId,
    });

    return {
      user: { _id: otherUser._id, name: otherUser.name },
      totalBalance: sharedExpenses.totalBalance,
      items: sharedExpenses.items,
    };
  },
});

// Amounts in input currency are converted once. A metadata-only edit must
// preserve the historical rate, including when the form resends the amount.
async function costFields(
  ctx: QueryCtx,
  input: { currency?: string; totalCost?: number },
  previous?: Doc<"expenses">,
) {
  const priorCurrency = previous?.originalCurrency ?? previous?.currency;
  const currency = input.currency ?? priorCurrency;
  const amount = input.totalCost;
  if (
    previous &&
    currency === priorCurrency &&
    (amount === undefined ||
      amount === (previous.originalTotalCost ?? previous.totalCost))
  ) {
    return { totalCost: previous.totalCost };
  }
  if (
    amount === undefined ||
    !Number.isFinite(amount) ||
    amount < 0 ||
    !currency
  )
    throw new Error("A valid non-negative amount and currency are required");
  if (currency === "USD")
    return {
      totalCost: amount,
      originalCurrency: undefined,
      originalTotalCost: undefined,
      exchangeRate: undefined,
      conversionDate: undefined,
    };
  const rate = await ctx.db
    .query("exchange_rates")
    .withIndex("by_currency_and_date", (q) => q.eq("currency", currency))
    .order("desc")
    .first();
  if (
    !rate ||
    !Number.isFinite(rate.rate) ||
    rate.rate <= 0 ||
    !Number.isFinite(amount / rate.rate)
  )
    throw new Error(`Exchange rate not available for ${currency}`);
  return {
    totalCost: amount / rate.rate,
    originalCurrency: currency,
    originalTotalCost: amount,
    exchangeRate: rate.rate,
    conversionDate: rate.date,
  };
}

// Add a new expense
export const addExpense = mutation({
  args: v.object({
    name: v.string(),
    date: v.string(), // ISO string
    totalCost: v.number(),
    currency: v.string(),
    category: v.optional(v.string()),
    connectionId: v.id("user_connections"),
    paidBy: v.id("users"),
    splitEqually: v.boolean(),
  }),
  returns: v.object({
    _id: v.id("expenses"),
    _creationTime: v.number(),
    splitEqually: v.boolean(),
    name: v.string(),
    date: v.string(),
    totalCost: v.number(),
    currency: v.string(),
    category: v.optional(v.string()),
    paidBy: v.id("users"),
    originalCurrency: v.optional(v.string()),
    originalTotalCost: v.optional(v.number()),
    exchangeRate: v.optional(v.number()),
    conversionDate: v.optional(v.string()),
    updatedAt: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const { userId, otherUserId, connection } = await requireParticipants(
      ctx,
      args.connectionId,
    );
    if (args.paidBy !== userId && args.paidBy !== otherUserId) {
      throw new Error("Payer must be a participant in this connection");
    }

    // Determine payer and non-payer
    const payerId = args.paidBy;
    const nonPayerId = payerId === userId ? otherUserId : userId;

    const expenseData = {
      name: args.name,
      date: args.date,
      category: args.category,
      ...(await costFields(ctx, args)),
      splitEqually: args.splitEqually,
      currency: "USD",
      paidBy: payerId,
    };

    await markLedgerChanged(ctx, connection, { next: expenseData });

    // Create the expense record
    const expenseId = await ctx.db.insert("expenses", {
      ...expenseData,
      ...indexFields(expenseData, payerId, nonPayerId),
    });

    // Create user_expenses records for both participants (using USD amounts)
    const payerAmounts = calculateExpenseAmounts(
      expenseData.totalCost,
      args.splitEqually,
      true,
    );
    const nonPayerAmounts = calculateExpenseAmounts(
      expenseData.totalCost,
      args.splitEqually,
      false,
    );

    await Promise.all([
      ctx.db.insert("user_expenses", {
        userId: payerId,
        otherUserId: nonPayerId,
        expenseId: expenseId,
        ...payerAmounts,
      }),
      ctx.db.insert("user_expenses", {
        userId: nonPayerId,
        otherUserId: payerId,
        expenseId: expenseId,
        ...nonPayerAmounts,
      }),
    ]);

    const newExpense = await ctx.db.get("expenses", expenseId);
    if (!newExpense || newExpense.splitEqually === undefined) {
      throw new Error("Failed to create expense");
    }

    return {
      ...publicExpense(newExpense),
      splitEqually: newExpense.splitEqually,
    };
  },
});

// Update an existing expense
export const updateExpense = mutation({
  args: updateExpenseValidator,
  handler: async (ctx, args) => {
    const { id, connectionId } = args;
    const { connection } = await requireParticipants(ctx, connectionId);

    const existingExpense = await ctx.db.get("expenses", id);
    if (!existingExpense) {
      throw new Error("Expense not found");
    }

    const existingUserExpenses = await sharesFor(ctx, id);

    const participantIds = [connection.inviterUserId, connection.inviteeUserId];
    const expenseUserIds = new Set(
      existingUserExpenses.map((userExpense) => userExpense.userId),
    );

    if (
      !participantIds.every((participantId) =>
        expenseUserIds.has(participantId),
      )
    ) {
      throw new Error("Expense does not belong to this connection");
    }

    if (!participantIds.includes(args.paidBy)) {
      throw new Error("Payer must be a participant in this connection");
    }

    const updateData = {
      category: args.category ?? existingExpense.category,
      ...(await costFields(ctx, args, existingExpense)),
      splitEqually: args.splitEqually,
      paidBy: args.paidBy,
      currency: "USD",
      name: args.name ?? existingExpense.name,
      date: args.date ?? existingExpense.date,
      updatedAt: new Date().toISOString(),
    };

    await markLedgerChanged(ctx, connection, {
      previous: existingUserExpenses,
      next: updateData,
    });

    await ctx.db.patch("expenses", id, {
      ...updateData,
      ...indexFields(
        updateData,
        connection.inviterUserId,
        connection.inviteeUserId,
      ),
    });

    // Get updated expense data
    const updatedExpense = await ctx.db.get("expenses", id);
    if (!updatedExpense) {
      throw new Error("Failed to get updated expense");
    }

    const payerId = args.paidBy;
    const totalCost = updateData.totalCost;
    const splitEqually = args.splitEqually;

    await Promise.all(
      existingUserExpenses.map((userExpense) =>
        ctx.db.patch("user_expenses", userExpense._id, {
          otherUserId:
            userExpense.userId === connection.inviterUserId
              ? connection.inviteeUserId
              : connection.inviterUserId,
          ...calculateExpenseAmounts(
            totalCost,
            splitEqually,
            userExpense.userId === payerId,
          ),
        }),
      ),
    );

    return { expense: publicExpense(updatedExpense) };
  },
});

// Delete an expense
export const deleteExpense = mutation({
  args: { id: v.id("expenses") },
  handler: async (ctx, args) => {
    const me = await getMeDocument(ctx);

    // Fetch the expense to verify ownership if necessary
    const existingExpense = await ctx.db.get("expenses", args.id);
    if (!existingExpense) {
      throw new Error("Expense not found");
    }

    const userExpenses = await sharesFor(ctx, args.id);

    const userExpensesUserIds = userExpenses.map((ue) => ue.userId);

    if (!userExpensesUserIds.includes(me._id)) {
      throw new Error("You are not a participant in this expense.");
    }
    const other = userExpensesUserIds.find((id) => id !== me._id);
    if (!other) throw new Error("Expected two distinct participants");
    const connection = await findConnectionBetweenUsers(ctx, me._id, other);
    if (!connection) throw new Error("Connection not found");
    await markLedgerChanged(ctx, connection, { previous: userExpenses });

    await Promise.all([
      ...userExpenses.map((ue) => ctx.db.delete("user_expenses", ue._id)),
      ctx.db.delete("expenses", args.id),
    ]);

    return { success: true };
  },
});
