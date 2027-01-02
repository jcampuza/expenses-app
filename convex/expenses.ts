import {
  query,
  mutation,
  type QueryCtx,
  type MutationCtx,
} from "./_generated/server";
import { ConvexError, v, type Infer } from "convex/values";
import {
  duplicateExpenseMessage,
  staleExpenseMessage,
} from "../shared/expenseWrites";
import { Doc, Id } from "./_generated/dataModel";
import {
  assertUsersConnection,
  getUsersSharedExpenses,
  pairBalance,
  sharedExpenseItem,
} from "./queries";
import { findConnectionBetweenUsers, markLedgerChanged } from "./ledger";
import { getMeDocument } from "./helpers";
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
} from "./expenseIndex";

// Validator for updating an expense
const updateExpenseValidator = v.object({
  id: v.id("expenses"),
  expectedRevision: v.optional(v.number()),
  name: v.optional(v.string()),
  date: v.optional(v.string()), // ISO string
  totalCost: v.optional(v.number()),
  currency: v.optional(v.string()),
  category: v.optional(v.string()),

  connectionId: v.id("user_connections"),
  paidBy: v.id("users"),
  splitEqually: v.boolean(),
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
    const { userId, connection } = await requireParticipants(ctx, connectionId);
    return searchPair(ctx, connection, userId, {
      search,
      payer,
      ...paginationOpts,
    });
  },
});

export async function searchPair(
  ctx: QueryCtx,
  connection: Doc<"user_connections">,
  userId: Id<"users">,
  {
    search,
    payer,
    cursor,
    numItems,
  }: {
    search: string;
    payer: "mine" | "theirs" | "all";
    cursor: string | null;
    numItems: number;
  },
) {
  const otherUserId =
    connection.inviterUserId === userId
      ? connection.inviteeUserId
      : connection.inviterUserId;
  if (
    userId !== connection.inviterUserId &&
    userId !== connection.inviteeUserId
  )
    throw new Error("Unauthorized");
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
  // Never show a partial history during an import.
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
      if (userAExpense.userId !== userId || userBExpense.userId !== otherUserId)
        throw new Error("Expense does not belong to this connection");
      return sharedExpenseItem(expense, userAExpense, userBExpense);
    }),
  );
  return { ...result, page, indexing, ledgerVersion };
}

// Keep the original response shape for open tabs and frontend rollback.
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

    const sharedExpenses = await getUsersSharedExpenses(
      ctx,
      userId,
      otherUserId,
    );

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

const createFields = {
  name: v.string(),
  date: v.string(), // ISO string
  totalCost: v.number(),
  currency: v.string(),
  category: v.optional(v.string()),
  connectionId: v.id("user_connections"),
  paidBy: v.id("users"),
  splitEqually: v.boolean(),
  requestId: v.optional(v.string()),
  allowDuplicate: v.optional(v.boolean()),
};
const createValidator = v.object(createFields);
type CreateInput = Infer<typeof createValidator>;

export async function possibleDuplicate(
  ctx: QueryCtx,
  connection: Doc<"user_connections">,
  args: CreateInput,
) {
  const start = Math.floor(Date.parse(args.date) / 86400000) * 86400000;
  if (!Number.isFinite(start)) throw new Error("Invalid expense date");
  const key = participantKey(
    connection.inviterUserId,
    connection.inviteeUserId,
  );
  const rows = ctx.db
    .query("expenses")
    .withIndex("by_pair_payer_instant", (q) =>
      q
        .eq("pairKey", key)
        .eq("paidBy", args.paidBy)
        .gte("dateMs", start)
        .lt("dateMs", start + 86400000),
    );
  for await (const row of rows) {
    if (
      (row.originalCurrency ?? row.currency) === args.currency &&
      (row.originalTotalCost ?? row.totalCost) === args.totalCost &&
      row.name.trim().toLowerCase() === args.name.trim().toLowerCase()
    )
      return true;
  }
  return false;
}

export const addExpense = mutation({
  args: createValidator,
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
    revision: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    const { userId, connection } = await requireParticipants(
      ctx,
      args.connectionId,
    );
    if (
      args.requestId !== undefined &&
      !/^[a-zA-Z0-9_-]{1,100}$/.test(args.requestId)
    )
      throw new ConvexError("Invalid submission ID");
    return createExpense(ctx, userId, connection, args);
  },
});

export async function createExpense(
  ctx: MutationCtx,
  userId: Id<"users">,
  connection: Doc<"user_connections">,
  args: CreateInput,
  expectedLedgerVersion?: number,
) {
  if (
    connection._id !== args.connectionId ||
    (userId !== connection.inviterUserId && userId !== connection.inviteeUserId)
  )
    throw new Error("Unauthorized");
  const otherUserId =
    connection.inviterUserId === userId
      ? connection.inviteeUserId
      : connection.inviterUserId;
  if (args.paidBy !== userId && args.paidBy !== otherUserId) {
    throw new Error("Payer must be a participant in this connection");
  }
  const { requestId } = args;
  const fingerprint = requestId
    ? await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          JSON.stringify([
            connection._id,
            args.name,
            args.date,
            args.totalCost,
            args.currency,
            args.category,
            args.paidBy,
            args.splitEqually,
          ]),
        ),
      )
    : undefined;
  if (requestId && fingerprint) {
    const prior = await ctx.db
      .query("expense_requests")
      .withIndex("by_user_request", (q) =>
        q.eq("userId", userId).eq("requestId", requestId),
      )
      .unique();
    if (prior) {
      const stored = new Uint8Array(prior.fingerprint);
      if (!new Uint8Array(fingerprint).every((byte, i) => byte === stored[i]))
        throw new ConvexError(
          "Submission ID already used for another expense.",
        );
      const existing = await ctx.db.get("expenses", prior.expenseId);
      if (
        !existing ||
        existing.pairKey !== participantKey(userId, otherUserId) ||
        existing.indexState !== "ready" ||
        existing.splitEqually === undefined ||
        existing.revision
      )
        throw new ConvexError(
          "This submission was already recorded and later changed or deleted.",
        );
      return {
        ...publicExpense(existing),
        splitEqually: existing.splitEqually,
      };
    }
  }
  if (
    expectedLedgerVersion !== undefined &&
    expectedLedgerVersion !== (connection.ledgerVersion ?? 0)
  )
    throw new ConvexError("History changed. Preview again.");
  if (
    requestId &&
    !args.allowDuplicate &&
    (await possibleDuplicate(ctx, connection, args))
  )
    throw new ConvexError(duplicateExpenseMessage);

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

  if (requestId && fingerprint)
    await ctx.db.insert("expense_requests", {
      userId,
      requestId,
      fingerprint,
      expenseId,
    });
  return {
    ...publicExpense(newExpense),
    splitEqually: newExpense.splitEqually,
  };
}

function checkRevision(expense: Doc<"expenses">, expected = 0) {
  if ((expense.revision ?? 0) !== expected)
    throw new ConvexError(staleExpenseMessage);
}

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
    checkRevision(existingExpense, args.expectedRevision);

    const updateData = {
      category: args.category ?? existingExpense.category,
      ...(await costFields(ctx, args, existingExpense)),
      splitEqually: args.splitEqually,
      paidBy: args.paidBy,
      currency: "USD",
      name: args.name ?? existingExpense.name,
      date: args.date ?? existingExpense.date,
      updatedAt: new Date().toISOString(),
      revision: (existingExpense.revision ?? 0) + 1,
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
  args: { id: v.id("expenses"), expectedRevision: v.optional(v.number()) },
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
    checkRevision(existingExpense, args.expectedRevision);
    await markLedgerChanged(ctx, connection, { previous: userExpenses });

    await Promise.all([
      ...userExpenses.map((ue) => ctx.db.delete("user_expenses", ue._id)),
      ctx.db.delete("expenses", args.id),
    ]);

    return { success: true };
  },
});
