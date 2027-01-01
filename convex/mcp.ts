import { v } from "convex/values";
import { workosClientId, workosIssuer } from "../shared/workos";
import { internalQuery, env } from "./_generated/server";
import { connectionBalances } from "./connections";
import { findAccount } from "./helpers";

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
    const issuer = workosIssuer(workosClientId(env.CONVEX_CLOUD_URL));
    const me = await findAccount(ctx, `${issuer}|${subject}`);
    if (!me) return null;
    const rows = await connectionBalances(ctx, me._id);
    return rows.map(({ name, totalBalance }) => ({ name, totalBalance }));
  },
});
