import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const rolloutFields = {
  mode: v.union(v.literal("clerk"), v.literal("pilot"), v.literal("workos")),
  frozen: v.boolean(),
  pilots: v.array(v.id("users")),
};

export default defineSchema({
  authRollout: defineTable(rolloutFields),
  identityLinks: defineTable({
    userId: v.id("users"),
    tokenIdentifier: v.string(),
  })
    .index("by_userId", ["userId"])
    .index("by_tokenIdentifier", ["tokenIdentifier"]),
  expenses: defineTable({
    name: v.string(),
    date: v.string(),
    category: v.optional(v.string()),
    totalCost: v.number(),
    currency: v.string(),
    paidBy: v.id("users"),

    originalCurrency: v.optional(v.string()),
    originalTotalCost: v.optional(v.number()),
    exchangeRate: v.optional(v.number()),
    conversionDate: v.optional(v.string()),
    updatedAt: v.optional(v.string()),
  }),

  exchange_rates: defineTable({
    currency: v.string(),
    rate: v.number(),
    date: v.string(),
  }).index("by_currency_and_date", ["currency", "date"]),

  user_expenses: defineTable({
    userId: v.id("users"),
    expenseId: v.id("expenses"),
    amountPaid: v.number(),
    amountOwed: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_expense", ["expenseId"]),

  user_connections: defineTable({
    inviterUserId: v.id("users"),
    inviteeUserId: v.id("users"),
    acceptedAt: v.string(), // ISO string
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
