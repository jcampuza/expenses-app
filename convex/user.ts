import { getMeDocument, requireAccountIdentity } from "./helpers";
import { v } from "convex/values";
import { profileFields } from "../shared/profile";
import { mutation, query } from "./_generated/server";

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
    const { identity, user, canCreate, frozen } =
      await requireAccountIdentity(ctx);
    const profile = profileFields(identity);

    if (user !== null) {
      if (
        !frozen &&
        ((profile.name && profile.name !== user.name) ||
          (profile.email && profile.email !== user.email))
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

    if (!canCreate)
      throw new Error("Account unavailable during sign-in transition");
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
    const { user } = await requireAccountIdentity(ctx);
    return user;
  },
});

// For protected routes - requires authenticated user
export const getCurrentUserAuthenticated = query({
  args: {},
  handler: async (ctx) => {
    return getMeDocument(ctx);
  },
});

// @deprecated Use getCurrentUserForPersistence or getCurrentUserAuthenticated instead
export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireAccountIdentity(ctx);
    return user;
  },
});
