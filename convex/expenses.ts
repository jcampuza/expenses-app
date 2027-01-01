import { query, mutation, QueryCtx } from "./_generated/server";
import { v } from "convex/values";
import { Doc, Id } from "./_generated/dataModel";
import {
  assertUsersConnection,
  getUsersSharedExpenses,
  pairBalance,
} from "./queries";
import { getMeDocument, getExpensesByUserId } from "./helpers";
import { paginationOptsValidator } from "convex/server";
import {
  expenseSearchLimit,
  maxExpensePageSize,
} from "../shared/expenseSearch";
import {
  indexFields,
  participantKey,
  publicExpense,
  sharesFor,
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
  return { userId, otherUserId };
}

// The header always uses the entire ledger, independent of search and page.
export const getSharedSummary = query({
  args: { connectionId: v.id("user_connections") },
  handler: async (ctx, { connectionId }) => {
    const { userId, otherUserId } = await requireParticipants(
      ctx,
      connectionId,
    );
    const [other, totalBalance] = await Promise.all([
      ctx.db.get("users", otherUserId),
      pairBalance(ctx, userId, otherUserId),
    ]);
    if (!other) throw new Error("Other user not found");
    return {
      user: { _id: other._id, name: other.name },
      totalBalance,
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
    const { userId, otherUserId } = await requireParticipants(
      ctx,
      connectionId,
    );
    const { cursor, numItems } = paginationOpts;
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
    const terms = (search.match(/[\p{L}\p{N}]+/gu) ?? [])
      .slice(0, 16)
      .map((term) => Array.from(term).slice(0, 32).join(""));
    if (indexing || (search.trim() && !terms.length))
      return { page: [], isDone: true, continueCursor: "", indexing };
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
    return { ...result, page, indexing };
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

// Helper function to validate connection and get participants
const validateConnectionAndGetParticipants = async (
  ctx: QueryCtx,
  connectionId: Id<"user_connections">,
  currentUserId: Id<"users">,
) => {
  const connection = await ctx.db.get("user_connections", connectionId);

  if (!connection) {
    throw new Error("Connection not found");
  }

  const isParticipant =
    connection.inviterUserId === currentUserId ||
    connection.inviteeUserId === currentUserId;

  if (!isParticipant) {
    throw new Error("You are not a participant in this connection");
  }

  const otherUserId =
    connection.inviterUserId === currentUserId
      ? connection.inviteeUserId
      : connection.inviterUserId;

  return { connection, otherUserId };
};

// Helper function to calculate expense amounts
const calculateExpenseAmounts = (
  totalCost: number,
  splitEqually: boolean,
  isPayerRecord: boolean,
) => {
  if (isPayerRecord) {
    return {
      amountPaid: totalCost,
      amountOwed: splitEqually ? totalCost / 2 : 0,
    };
  } else {
    return {
      amountPaid: 0,
      amountOwed: splitEqually ? totalCost / 2 : totalCost,
    };
  }
};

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
    const me = await getMeDocument(ctx);

    // Validate connection and get participants
    const { otherUserId } = await validateConnectionAndGetParticipants(
      ctx,
      args.connectionId,
      me._id,
    );

    if (args.paidBy !== me._id && args.paidBy !== otherUserId) {
      throw new Error("Payer must be a participant in this connection");
    }

    // Determine payer and non-payer
    const payerId = args.paidBy;
    const nonPayerId = payerId === me._id ? otherUserId : me._id;

    let finalTotalCost = args.totalCost;
    let expenseData: Omit<Doc<"expenses">, "_id" | "_creationTime"> = {
      name: args.name,
      date: args.date,
      category: args.category,
      totalCost: finalTotalCost,
      currency: "USD",
      paidBy: payerId,
    };

    // Handle foreign currency conversion
    if (args.currency !== "USD") {
      // Get the latest exchange rate
      const exchangeRate = await ctx.db
        .query("exchange_rates")
        .withIndex("by_currency_and_date", (q) =>
          q.eq("currency", args.currency),
        )
        .order("desc")
        .first();

      if (!exchangeRate) {
        throw new Error(`Exchange rate not available for ${args.currency}`);
      }

      // Convert to USD (rate is how many foreign units per USD, so divide)
      finalTotalCost = args.totalCost / exchangeRate.rate;

      // Add original currency information
      expenseData = {
        ...expenseData,
        totalCost: finalTotalCost,
        originalCurrency: args.currency,
        originalTotalCost: args.totalCost,
        exchangeRate: exchangeRate.rate,
        conversionDate: exchangeRate.date,
      };
    }

    // Create the expense record
    const expenseId = await ctx.db.insert("expenses", {
      ...expenseData,
      ...indexFields(expenseData, payerId, nonPayerId),
    });

    // Create user_expenses records for both participants (using USD amounts)
    const payerAmounts = calculateExpenseAmounts(
      finalTotalCost,
      args.splitEqually,
      true,
    );
    const nonPayerAmounts = calculateExpenseAmounts(
      finalTotalCost,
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
    if (!newExpense) {
      throw new Error("Failed to create expense");
    }

    return publicExpense(newExpense);
  },
});

// Update an existing expense
export const updateExpense = mutation({
  args: updateExpenseValidator,
  handler: async (ctx, args) => {
    const me = await getMeDocument(ctx);

    const { id, connectionId } = args;

    const connection = await ctx.db.get("user_connections", connectionId);

    if (!connection) {
      throw new Error("Connection not found");
    }

    const isInviter = connection.inviterUserId === me._id;
    const isInvitee = connection.inviteeUserId === me._id;

    if (!isInviter && !isInvitee) {
      throw new Error("You are not a participant in this connection");
    }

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
      existingUserExpenses.length !== 2 ||
      !participantIds.every((participantId) =>
        expenseUserIds.has(participantId),
      )
    ) {
      throw new Error("Expense does not belong to this connection");
    }

    if (!participantIds.includes(args.paidBy)) {
      throw new Error("Payer must be a participant in this connection");
    }

    // Handle currency conversion for updates
    let finalTotalCost = args.totalCost ?? existingExpense.totalCost;
    let updateData: Omit<Doc<"expenses">, "_id" | "_creationTime"> = {
      category: args.category ?? existingExpense.category,
      totalCost: finalTotalCost,
      paidBy: args.paidBy ?? existingExpense.paidBy,
      currency: "USD",
      name: args.name ?? existingExpense.name,
      date: args.date ?? existingExpense.date,
      updatedAt: new Date().toISOString(),
    };

    // Handle foreign currency conversion if currency is provided
    if (args.currency && args.currency !== "USD") {
      const currency = args.currency; // TypeScript now knows this is not undefined
      // Get the latest exchange rate
      const exchangeRate = await ctx.db
        .query("exchange_rates")
        .withIndex("by_currency_and_date", (q) => q.eq("currency", currency))
        .order("desc")
        .first();

      if (!exchangeRate) {
        throw new Error(`Exchange rate not available for ${currency}`);
      }

      // Convert to USD (rate is how many foreign units per USD, so divide)
      finalTotalCost =
        (args.totalCost ?? existingExpense.totalCost) / exchangeRate.rate;

      // Add original currency information
      updateData = {
        ...updateData,
        totalCost: finalTotalCost,
        originalCurrency: args.currency,
        originalTotalCost: args.totalCost ?? existingExpense.totalCost,
        exchangeRate: exchangeRate.rate,
        conversionDate: exchangeRate.date,
      };
    } else if (args.currency === "USD") {
      // If updating to USD, clear the original currency fields
      updateData = {
        ...updateData,
        originalCurrency: undefined,
        originalTotalCost: undefined,
        exchangeRate: undefined,
        conversionDate: undefined,
      };
    }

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
    const totalCost = finalTotalCost; // Use the converted USD amount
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

    // Delete every participant row atomically, including any historical malformed rows.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    const userExpenses = await ctx.db
      .query("user_expenses")
      .withIndex("by_expense", (q) => q.eq("expenseId", args.id))
      .collect();

    const userExpensesUserIds = userExpenses.map((ue) => ue.userId);

    if (!userExpensesUserIds.includes(me._id)) {
      throw new Error("You are not a participant in this expense.");
    }

    await Promise.all([
      ...userExpenses.map((ue) => ctx.db.delete("user_expenses", ue._id)),
      ctx.db.delete("expenses", args.id),
    ]);

    return { success: true };
  },
});
