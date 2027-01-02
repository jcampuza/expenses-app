import { v } from "convex/values";
import { mcpTrialUrl, workosClientId, workosIssuer } from "../shared/workos";
import {
  internalQuery,
  internalMutation,
  env,
  type QueryCtx,
} from "./_generated/server";
import { base64url } from "jose";
import { ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { previewInput, confirmInput } from "../shared/mcpCreate";
import { calculateExpenseAmounts } from "../shared/expenseAmounts";
import { pairPending } from "./expenseIndex";
import { displayedDollars } from "../shared/dollars";
import { chatGPTClient } from "../shared/mcp";
import { searchInput, searchOutput } from "../shared/mcpSearch";
import { getUsersConnections } from "./queries";
import { searchPair, possibleDuplicate, createExpense } from "./expenses";
import { connectionBalances } from "./connections";
import { findAccount } from "./helpers";

function account(ctx: QueryCtx, subject: string) {
  const issuer = workosIssuer(workosClientId(env.CONVEX_CLOUD_URL));
  return findAccount(ctx, `${issuer}|${subject}`);
}

async function namedConnection(
  ctx: QueryCtx,
  userId: Id<"users">,
  person: string,
) {
  const connections = await getUsersConnections(ctx, userId);
  const matches = (
    await Promise.all(
      connections.map(async (c) => {
        const otherId =
          c.inviterUserId === userId ? c.inviteeUserId : c.inviterUserId;
        const other = await ctx.db.get("users", otherId);
        return other?.name.trim().toLowerCase() === person.toLowerCase()
          ? { connection: c, otherId }
          : null;
      }),
    )
  ).filter((c) => c !== null);
  return matches.length === 1 ? matches[0] : null;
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
    const match = await namedConnection(ctx, me._id, person);
    if (!match) return "no_match" as const;
    const { connection } = match;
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

const lifetime = 10 * 60 * 1000;
const identity = {
  subject: v.string(),
  clientId: v.string(),
  sessionId: v.string(),
  input: v.string(),
};
type Actor = { subject: string; clientId: string; sessionId: string };
async function prepare(
  ctx: QueryCtx,
  actor: Actor,
  fields: unknown,
  issued: number,
  version?: number,
) {
  const secret = env.MCP_PREVIEW_SECRET;
  if (
    env.CONVEX_CLOUD_URL !== mcpTrialUrl ||
    !secret ||
    secret.length < 32 ||
    !env.MCP_CREATE_SUBJECT ||
    env.MCP_CREATE_SUBJECT !== actor.subject ||
    actor.clientId !== chatGPTClient ||
    !actor.sessionId
  )
    return null;
  const me = await account(ctx, actor.subject);
  if (!me) return null;
  const draft = previewInput.parse(fields);
  const match = await namedConnection(ctx, me._id, draft.person);
  if (!match) return "no_match" as const;
  const { connection, otherId } = match;
  if (!connection.inviterBalance || (await pairPending(ctx, me._id, otherId)))
    return "unavailable" as const;
  const args = {
    connectionId: connection._id,
    name: draft.name,
    date: draft.date,
    totalCost: draft.totalUSD,
    currency: "USD",
    paidBy: draft.payer === "mine" ? me._id : otherId,
    splitEqually: draft.splitEqually,
  };
  const myShareUSD = displayedDollars(
    calculateExpenseAmounts(
      draft.totalUSD,
      draft.splitEqually,
      draft.payer === "mine",
    ).amountOwed,
  );
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  const revision = version ?? connection.ledgerVersion ?? 0;
  const data = encoder.encode(
    JSON.stringify([
      "preview-v1",
      actor.subject,
      actor.clientId,
      actor.sessionId,
      me._id,
      connection._id,
      otherId,
      issued,
      revision,
      draft,
    ]),
  );
  return {
    key,
    data,
    revision,
    userId: me._id,
    connection,
    args,
    summary: { ...draft, myShareUSD },
  };
}

export const preview = internalQuery({
  args: { ...identity, issued: v.number() },
  handler: async (ctx, { input, issued, ...actor }) => {
    const ready = await prepare(ctx, actor, JSON.parse(input), issued);
    if (!ready || typeof ready === "string") return ready;
    if (await possibleDuplicate(ctx, ready.connection, ready.args))
      return "duplicate" as const;
    const signature = await crypto.subtle.sign("HMAC", ready.key, ready.data);
    return {
      ...ready.summary,
      previewToken: `${issued}.${ready.revision}.${base64url.encode(new Uint8Array(signature))}`,
      expiresAt: new Date(issued + lifetime).toISOString(),
    };
  },
});

export const add = internalMutation({
  args: identity,
  handler: async (ctx, { input, ...actor }) => {
    const {
      previewToken,
      confirmed: _confirmed,
      ...draft
    } = confirmInput.parse(JSON.parse(input));
    const [time, version, signature] = previewToken.split(".");
    const issued = Number(time);
    if (issued > Date.now() || Date.now() >= issued + lifetime)
      return "expired" as const;
    const ready = await prepare(ctx, actor, draft, issued, Number(version));
    if (!ready || typeof ready === "string") return ready;
    if (
      !(await crypto.subtle.verify(
        "HMAC",
        ready.key,
        new Uint8Array(base64url.decode(signature)),
        ready.data,
      ))
    )
      return "invalid" as const;
    try {
      await createExpense(
        ctx,
        ready.userId,
        ready.connection,
        { ...ready.args, requestId: `mcp:${signature}` },
        ready.revision,
      );
    } catch (error) {
      if (error instanceof ConvexError) return "changed" as const;
      throw error;
    }
    return { ...ready.summary, recorded: true as const };
  },
});
