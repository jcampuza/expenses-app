import { v } from "convex/values";
import { mcpTrialUrl, workosClientId, workosIssuer } from "../shared/workos";
import { internalQuery, env, type QueryCtx } from "./_generated/server";
import { displayedDollars } from "../shared/dollars";
import { chatGPTClient } from "../shared/mcp";
import { searchInput, searchOutput } from "../shared/mcpSearch";
import { getUsersConnections } from "./queries";
import { searchPair } from "./expenses";
import { connectionBalances } from "./connections";
import { findAccount } from "./helpers";

function account(ctx: QueryCtx, subject: string) {
  const issuer = workosIssuer(workosClientId(env.CONVEX_CLOUD_URL));
  return findAccount(ctx, `${issuer}|${subject}`);
}

export const balances = internalQuery({
  args: { subject: v.string() },
  returns: v.union(
    v.null(),
    v.array(
      v.object({
        name: v.string(),
        totalBalance: v.union(v.number(), v.null()),
      }),
    ),
  ),
  handler: async (ctx, { subject }) => {
    const me = await account(ctx, subject);
    if (!me) return null;
    const rows = await connectionBalances(ctx, me._id);
    return rows.map(({ name, totalBalance }) => ({ name, totalBalance }));
  },
});

// Explicit staging grant. WorkOS default scopes alone never grant expense access.
export const search = internalQuery({
  args: { subject: v.string(), clientId: v.string(), input: v.string() },
  handler: async (ctx, { subject, clientId, input }) => {
    if (
      env.CONVEX_CLOUD_URL !== mcpTrialUrl ||
      !env.MCP_SEARCH_SUBJECT ||
      env.MCP_SEARCH_SUBJECT !== subject ||
      clientId !== chatGPTClient
    )
      return null;
    const me = await account(ctx, subject);
    if (!me) return null;
    const {
      person,
      search = "",
      payer = "all",
      limit = 10,
      next,
    } = searchInput.parse(JSON.parse(input));
    const connections = await getUsersConnections(ctx, me._id);
    const matches = (
      await Promise.all(
        connections.map(async (c) => {
          const other = await ctx.db.get(
            "users",
            c.inviterUserId === me._id ? c.inviteeUserId : c.inviterUserId,
          );
          return other?.name.trim().toLowerCase() === person.toLowerCase()
            ? c
            : null;
        }),
      )
    ).filter((c) => c !== null);
    if (matches.length !== 1) return "no_match" as const;
    const connection = matches[0];
    if (next && next.ledgerVersion !== (connection.ledgerVersion ?? 0))
      return "changed" as const;
    const result = await searchPair(ctx, connection, me._id, {
      search,
      payer,
      numItems: limit,
      cursor: next?.cursor ?? null,
    });
    if (result.indexing) return "unavailable" as const;
    return searchOutput.parse({
      expenses: result.page.map(({ expense: e, userAExpense }) => ({
        name: e.name,
        date: e.date,
        category: e.category ?? null,
        payer: e.paidBy === me._id ? "mine" : "theirs",
        totalUSD: displayedDollars(e.totalCost),
        myShareUSD: displayedDollars(userAExpense.amountOwed),
        original:
          e.originalCurrency && e.originalTotalCost !== undefined
            ? { amount: e.originalTotalCost, currency: e.originalCurrency }
            : null,
      })),
      next: result.isDone
        ? null
        : {
            cursor: result.continueCursor,
            ledgerVersion: result.ledgerVersion,
          },
    });
  },
});
