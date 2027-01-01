import { v } from "convex/values";
import { dualClientId, workosIssuer } from "../shared/workos-preview";
import {
  env,
  internalMutation,
  query,
  type QueryCtx,
} from "./_generated/server";
import { rolloutFields } from "./schema";
export const maxUsers = 100;

export function requireDual(deploymentUrl: string) {
  const clientId = dualClientId(env.CONVEX_CLOUD_URL);
  if (!clientId || deploymentUrl !== env.CONVEX_CLOUD_URL) {
    throw new Error("Deployment is not approved for this rollout");
  }
  return {
    clerkIssuer: env.NEXT_PUBLIC_CLERK_FRONTEND_API_URL,
    workosIssuer: workosIssuer(clientId),
  };
}

export async function getRollout(ctx: QueryCtx) {
  return (
    (await ctx.db.query("authRollout").unique()) ?? {
      mode: "clerk" as const,
      frozen: false,
      pilots: [],
    }
  );
}

export const current = query({
  args: {},
  handler: async (ctx) => {
    requireDual(env.CONVEX_CLOUD_URL);
    const { mode, frozen } = await getRollout(ctx);
    return { mode, frozen };
  },
});

export const set = internalMutation({
  args: { deploymentUrl: v.string(), ...rolloutFields },
  returns: v.null(),
  handler: async (ctx, { deploymentUrl, ...next }) => {
    requireDual(deploymentUrl);
    const previous = await ctx.db.query("authRollout").unique();
    const mode = previous?.mode ?? "clerk";
    if (
      next.mode !== mode &&
      (!next.frozen || (!previous?.frozen && next.mode !== "clerk"))
    ) {
      throw new Error("Freeze before switching providers");
    }
    const pilots = new Set(next.pilots);
    if (
      (next.mode === "pilot") !== pilots.size > 0 ||
      pilots.size !== next.pilots.length
    ) {
      throw new Error("Specify distinct pilot users only in pilot mode");
    }
    if (next.mode !== "clerk") {
      const users = await ctx.db.query("users").take(maxUsers + 1);
      if (!users.length || users.length > maxUsers)
        throw new Error("Invalid rollout size");
      for (const user of users) {
        const link = await ctx.db
          .query("identityLinks")
          .withIndex("by_userId", (q) => q.eq("userId", user._id))
          .unique();
        if (!link) throw new Error("Incomplete identity migration");
        pilots.delete(user._id);
      }
      if (pilots.size) throw new Error("Unknown pilot");
    }
    if (previous) await ctx.db.replace("authRollout", previous._id, next);
    else await ctx.db.insert("authRollout", next);
    return null;
  },
});

export async function writesFrozen(ctx: QueryCtx) {
  return !!dualClientId(env.CONVEX_CLOUD_URL) && (await getRollout(ctx)).frozen;
}
