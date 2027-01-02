import {
  internalMutation,
  mutation,
  query,
  MutationCtx,
} from "./_generated/server";
import { v } from "convex/values";
import { getMeDocument } from "./helpers";
import { emptyBalance, findConnectionBetweenUsers } from "./ledger";
import { participantKey } from "./expenseIndex";

function generateInvitationToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function generateUniqueInvitationToken(ctx: MutationCtx) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = generateInvitationToken();
    const existing = await ctx.db
      .query("invitations")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    if (!existing) {
      return token;
    }
  }

  throw new Error("Failed to generate a unique invitation token");
}

// Get an invitation link for a user
export const getInvitationLink = mutation({
  args: {},
  returns: v.object({
    invitationLink: v.string(),
  }),
  handler: async (ctx) => {
    const me = await getMeDocument(ctx);

    if (!me) {
      throw new Error("Inviter not found");
    }

    const token = await generateUniqueInvitationToken(ctx);
    const expirationTime = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours from now

    // Store the invitation in the database
    await ctx.db.insert("invitations", {
      isUsed: false,
      token,
      inviterUserId: me._id,
      createdAt: new Date().toISOString(),
      expirationTime: expirationTime.toISOString(),
    });

    // Return the invitation link
    return {
      invitationLink: `/invite/${token}`,
    };
  },
});

// Expire all invitations for a user
export const expireAllInvitations = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const me = await getMeDocument(ctx);

    // This operation promises to process all matching invitations atomically.
    // TODO: migrate to resumable batches before scaling invitation volume.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    const invitations = await ctx.db
      .query("invitations")
      .withIndex("by_inviter_user_id", (q) => q.eq("inviterUserId", me._id))
      .collect();

    const now = Date.now();
    const epochIso = new Date(0).toISOString();
    await Promise.all(
      invitations
        .filter(
          (invitation) => new Date(invitation.expirationTime).getTime() > now,
        )
        .map((invitation) =>
          ctx.db.patch("invitations", invitation._id, {
            expirationTime: epochIso,
          }),
        ),
    );

    return null;
  },
});

// Get user information from an invitation token
export const getInvitation = query({
  args: {
    token: v.string(),
  },
  returns: v.object({
    inviter: v.object({
      name: v.string(),
    }),
    invitation: v.object({
      token: v.string(),
      inviterUserId: v.string(),
      expirationTime: v.string(),
      isUsed: v.boolean(),
      createdAt: v.string(),
    }),
  }),
  handler: async (ctx, args) => {
    const { token } = args;

    const me = await getMeDocument(ctx);

    // Find the invitation
    const invitation = await ctx.db
      .query("invitations")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();

    if (!invitation) {
      throw new Error("Invitation not found");
    }

    // Check if the invitation is for the current user
    if (invitation.inviterUserId === me._id) {
      throw new Error("You cannot accept your own invitation");
    }

    // Get the inviter's information
    const inviter = await ctx.db.get("users", invitation.inviterUserId);
    if (!inviter) {
      throw new Error("Inviter not found");
    }

    const connection = await findConnectionBetweenUsers(
      ctx,
      inviter._id,
      me._id,
    );

    if (connection) {
      throw new Error("You are already connected to this user");
    }

    return {
      inviter: {
        name: inviter.name,
      },
      invitation: {
        token: invitation.token,
        inviterUserId: invitation.inviterUserId,
        expirationTime: invitation.expirationTime,
        isUsed: invitation.isUsed,
        createdAt: invitation.createdAt,
      },
    };
  },
});

// Accept an invitation
export const acceptInvitation = mutation({
  args: {
    token: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { token } = args;

    const me = await getMeDocument(ctx);

    // Find the invitation
    const invitation = await ctx.db
      .query("invitations")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();

    if (!invitation) {
      throw new Error("Invitation not found");
    }

    if (invitation.isUsed) {
      throw new Error("Invitation has already been used");
    }

    // Check if the invitation has expired
    if (new Date(invitation.expirationTime) < new Date()) {
      throw new Error("Invitation has expired");
    }

    const inviter = await ctx.db.get("users", invitation.inviterUserId);
    if (!inviter) {
      throw new Error("Inviter not found");
    }

    // Check if the invitation is for the current user
    if (inviter._id === me._id) {
      throw new Error("You cannot accept your own invitation");
    }

    const existingConnection = await findConnectionBetweenUsers(
      ctx,
      inviter._id,
      me._id,
    );

    if (existingConnection) {
      throw new Error("You are already connected to this user");
    }

    // Mark the invitation as used
    await ctx.db.patch("invitations", invitation._id, {
      isUsed: true,
    });

    // Never initialize a pre-existing imported history to zero.
    const key = participantKey(inviter._id, me._id);
    const prior = await ctx.db
      .query("expenses")
      .withIndex("by_pair_instant", (q) => q.eq("pairKey", key))
      .first();
    await ctx.db.insert("user_connections", {
      inviterBalance: prior ? undefined : emptyBalance,
      inviterUserId: inviter._id,
      inviteeUserId: me._id,
      acceptedAt: new Date().toISOString(),
    });

    return null;
  },
});

export const deleteExpiredInvitations = internalMutation({
  args: {},
  handler: async (ctx) => {
    // This operation promises to process all matching invitations atomically.
    // TODO: migrate to resumable batches before scaling invitation volume.
    // eslint-disable-next-line @convex-dev/no-collect-in-query
    const invitations = await ctx.db
      .query("invitations")
      .withIndex("by_creation_time", (q) =>
        q.lte(
          "_creationTime",
          new Date(Date.now() - 24 * 60 * 60 * 1000).getTime(),
        ),
      )
      .collect();

    const now = Date.now();
    await Promise.all(
      invitations
        .filter(
          (invitation) => new Date(invitation.expirationTime).getTime() < now,
        )
        .map((invitation) => ctx.db.delete("invitations", invitation._id)),
    );
  },
});
