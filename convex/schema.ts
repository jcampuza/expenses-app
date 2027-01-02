import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  expenses: defineTable({
    name: v.string(),
    date: v.string(),
    category: v.optional(v.string()),
    totalCost: v.number(),
    currency: v.string(),
    paidBy: v.id("users"),
    splitEqually: v.optional(v.boolean()),

    originalCurrency: v.optional(v.string()),
    originalTotalCost: v.optional(v.number()),
    exchangeRate: v.optional(v.number()),
    conversionDate: v.optional(v.string()),
    updatedAt: v.optional(v.string()),
    revision: v.optional(v.number()),
    // Pending imports and quarantined records can lack derived fields.
    pairKey: v.optional(v.string()),
    searchText: v.optional(v.string()),
    dateMs: v.optional(v.number()),
    indexState: v.optional(
      v.union(v.literal("ready"), v.literal("quarantined")),
    ),
  })
    .index("by_index_state", ["indexState"])
    .index("by_pair_instant", ["pairKey", "dateMs"])
    .index("by_pair_payer_instant", ["pairKey", "paidBy", "dateMs"])
    .searchIndex("search_expenses", {
      searchField: "searchText",
      filterFields: ["pairKey", "paidBy"],
    }),

  // Survives expense deletion so a delayed retry cannot resurrect a purchase.
  expense_requests: defineTable({
    userId: v.id("users"),
    requestId: v.string(),
    fingerprint: v.bytes(),
    expenseId: v.id("expenses"),
  }).index("by_user_request", ["userId", "requestId"]),

  exchange_rates: defineTable({
    currency: v.string(),
    rate: v.number(),
    date: v.string(),
  }).index("by_currency_and_date", ["currency", "date"]),

  user_expenses: defineTable({
    userId: v.id("users"),
    otherUserId: v.optional(v.id("users")),
    expenseId: v.id("expenses"),
    amountPaid: v.number(),
    amountOwed: v.number(),
  })
    .index("by_participants", ["userId", "otherUserId"])
    .index("by_expense", ["expenseId"]),

  user_connections: defineTable({
    inviterUserId: v.id("users"),
    inviteeUserId: v.id("users"),
    acceptedAt: v.string(), // ISO string
    ledgerVersion: v.optional(v.number()),
    inviterBalance: v.optional(
      v.object({
        total: v.number(),
        correction: v.number(),
        count: v.number(),
      }),
    ),
  })
    .index("by_inviter_and_invitee", ["inviterUserId", "inviteeUserId"])
    .index("by_invitee", ["inviteeUserId"]),

  invitations: defineTable({
    token: v.string(), // primary key in drizzle, but Convex uses _id
    inviterUserId: v.id("users"),
    expirationTime: v.string(), // ISO string
    isUsed: v.boolean(),
    createdAt: v.string(), // ISO string
  })
    .index("by_token", ["token"])
    .index("by_inviter_user_id", ["inviterUserId"]),

  users: defineTable({
    name: v.string(),
    email: v.optional(v.string()),
    tokenIdentifier: v.string(),
  }).index("by_token_identifier", ["tokenIdentifier"]),
});
