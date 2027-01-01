import { createTool, McpServer, vMcpUser } from "@convex-dev/mcp";
import { ConvexError, v } from "convex/values";
import { previewUrl } from "../shared/workos";
import { api, components, internal } from "./_generated/api";
import type { DataModel, Id } from "./_generated/dataModel";
import { env, internalQuery } from "./_generated/server";
import { connectionBalances } from "./connections";
import { getMeDocument } from "./helpers";

const read = "balances:read";
const result = v.object({
  balances: v.array(
    v.object({
      name: v.string(),
      amountUSD: v.number(),
      direction: v.union(
        v.literal("you_owe"),
        v.literal("owed_to_you"),
        v.literal("settled"),
      ),
    }),
  ),
});

export function trialEnabled() {
  return env.CONVEX_CLOUD_URL === previewUrl && !!env.MCP_CONSENT_URL;
}

export const balances = internalQuery({
  args: { user: vMcpUser(v.id("users")), person: v.optional(v.string()) },
  returns: result,
  handler: async (ctx, { user, person }) => {
    if (
      !trialEnabled() ||
      !user.scopes.includes(read) ||
      !(await ctx.db.get("users", user.userId))
    )
      throw new ConvexError("Balance access unavailable");
    const rows = await connectionBalances(ctx, user.userId);
    const matches =
      person === undefined
        ? rows
        : rows.filter(
            (row) => row.name.toLowerCase() === person.trim().toLowerCase(),
          );
    if (person !== undefined && matches.length !== 1)
      throw new ConvexError(
        "No unique matching connection. Omit person to list your balances.",
      );
    return {
      balances: matches.map(({ name, totalBalance }) => {
        const amountUSD = Number(
          Math.abs(totalBalance).toLocaleString("en-US", {
            maximumFractionDigits: 2,
            useGrouping: false,
          }),
        );
        return {
          name,
          amountUSD,
          direction:
            amountUSD === 0
              ? ("settled" as const)
              : totalBalance > 0
                ? ("owed_to_you" as const)
                : ("you_owe" as const),
        };
      }),
    };
  },
});

const tool = createTool<Id<"users">>();
export const server: McpServer<Id<"users">> = new McpServer(components.mcp, {
  name: "expensemate",
  title: "ExpenseMate (staging)",
  version: "0.1.0",
  consentUrl: env.MCP_CONSENT_URL ?? "",
  deviceFlow: false,
  scopes: {
    [read]: "View connected people's names and your shared balances in USD",
  },
  tools: {
    get_balance: tool({
      description:
        "Get your USD balance with one person by exact full name, or omit person to list all your connections. you_owe means you owe them; owed_to_you means they owe you.",
      args: { person: v.optional(v.string()) },
      returns: result,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
      meta: { securitySchemes: [{ type: "oauth2", scopes: [read] }] },
      scope: read,
      handler: (ctx, args, user) =>
        ctx.runQuery(internal.mcp.balances, { ...args, user }),
    }),
  },
});

export const { getAuthRequest, authorize, listConnections, revokeConnection } =
  server.api<DataModel>({
    async getUserId(ctx): Promise<Id<"users"> | null> {
      if (!trialEnabled()) return null;
      const user =
        "db" in ctx
          ? await getMeDocument(ctx)
          : await ctx.runQuery(api.user.getCurrentUserAuthenticated, {});
      return user._id;
    },
  });
