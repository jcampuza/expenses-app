import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { getRollout, requireDual, maxUsers } from "./rollout";

function hasIssuer(token: string, issuer: string) {
  const [origin, subject, ...extra] = token.split("|");
  return (
    origin === issuer &&
    /^user_[a-zA-Z0-9_-]+$/.test(subject ?? "") &&
    !extra.length
  );
}

// The reviewed manifest covers this entire small deployment in one transaction.
// No user creation, email matching or changes to existing financial references.
export const migrate = internalMutation({
  args: {
    deploymentUrl: v.string(),
    apply: v.boolean(),
    links: v.array(
      v.object({
        userId: v.id("users"),
        clerkTokenIdentifier: v.string(),
        workosTokenIdentifier: v.string(),
      }),
    ),
  },
  returns: v.object({ inserted: v.number(), unchanged: v.number() }),
  handler: async (ctx, { deploymentUrl, apply, links }) => {
    const { clerkIssuer, workosIssuer } = requireDual(deploymentUrl);
    const rollout = await getRollout(ctx);
    if (apply && (rollout.mode !== "clerk" || !rollout.frozen)) {
      throw new Error("Apply requires a frozen Clerk rollout");
    }
    const users = await ctx.db.query("users").take(maxUsers + 1);
    if (
      !links.length ||
      links.length > maxUsers ||
      links.length !== users.length
    ) {
      throw new Error("Manifest must cover every user");
    }
    const manifest = new Map(links.map((link) => [link.userId, link]));
    if (
      new Set(links.map((l) => l.workosTokenIdentifier)).size !==
        links.length ||
      new Set(links.map((l) => l.clerkTokenIdentifier)).size !== links.length
    ) {
      throw new Error("Duplicate identity in manifest");
    }
    for (const user of users) {
      const link = manifest.get(user._id);
      if (
        !link ||
        link.clerkTokenIdentifier !== user.tokenIdentifier ||
        !hasIssuer(user.tokenIdentifier, clerkIssuer) ||
        !hasIssuer(link.workosTokenIdentifier, workosIssuer)
      ) {
        throw new Error("Missing, stale or invalid identity mapping");
      }
    }
    const existing = await ctx.db.query("identityLinks").take(maxUsers + 1);
    for (const link of existing) {
      if (
        manifest.get(link.userId)?.workosTokenIdentifier !==
        link.tokenIdentifier
      ) {
        throw new Error("Existing identity link conflicts with manifest");
      }
      manifest.delete(link.userId);
    }
    if (apply) {
      for (const link of manifest.values()) {
        await ctx.db.insert("identityLinks", {
          userId: link.userId,
          tokenIdentifier: link.workosTokenIdentifier,
        });
      }
    }
    return { inserted: manifest.size, unchanged: existing.length };
  },
});
