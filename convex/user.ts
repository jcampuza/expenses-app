import { requireIdentity } from "./helpers";
import { v } from "convex/values";
import { profileFields } from "../shared/profile";
import { mutation, query, QueryCtx, MutationCtx } from "./_generated/server";

const getUserByTokenIdentifier = async (
  ctx: QueryCtx | MutationCtx,
  tokenIdentifier: string,
) => {
  return await ctx.db
    .query("users")
    .withIndex("by_token_identifier", (q) =>
      q.eq("tokenIdentifier", tokenIdentifier),
    )
    .unique();
};

export const persist = mutation({
  args: {},
  returns: {
    userId: v.id("users"),
    status: v.union(
      v.literal("created"),
      v.literal("updated"),
      v.literal("no-change"),
    ),
  },
  handler: async (ctx) => {
    const identity = await requireIdentity(
      ctx,
      "Called storeUser without authentication present",
    );

    const user = await getUserByTokenIdentifier(ctx, identity.tokenIdentifier);
    const profile = profileFields(identity);

    if (user !== null) {
      if (
        (profile.name && profile.name !== user.name) ||
        (profile.email && profile.email !== user.email)
      ) {
        await ctx.db.patch("users", user._id, profile);

        return {
          userId: user._id,
          status: "updated",
        } as const;
      }

      return {
        userId: user._id,
        status: "no-change",
      } as const;
    }

    const userId = await ctx.db.insert("users", {
      name: profile.name ?? "Anonymous",
      email: profile.email ?? "",
      tokenIdentifier: identity.tokenIdentifier,
    });

    return {
      userId,
      status: "created",
    } as const;
  },
});

// For user persistence - allows null return for new users
export const getCurrentUserForPersistence = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(
      ctx,
      "Called getCurrentUserForPersistence without authentication present",
    );

    const user = await getUserByTokenIdentifier(ctx, identity.tokenIdentifier);

    // Return null for non-existent users instead of throwing an error
    // This allows the hook to properly detect new users and create them
    return user;
  },
});

// For protected routes - requires authenticated user
export const getCurrentUserAuthenticated = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(ctx, "Not authenticated");

    const user = await getUserByTokenIdentifier(ctx, identity.tokenIdentifier);

    if (!user) {
      throw new Error("User not found in database");
    }

    return user;
  },
});

// @deprecated Use getCurrentUserForPersistence or getCurrentUserAuthenticated instead
export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const identity = await requireIdentity(
      ctx,
      "Called getCurrentUser without authentication present",
    );

    const user = await getUserByTokenIdentifier(ctx, identity.tokenIdentifier);

    // Return null for non-existent users instead of throwing an error
    // This allows the hook to properly detect new users and create them
    return user;
  },
});
