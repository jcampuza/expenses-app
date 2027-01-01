import { Clerk } from "@clerk/clerk-js/no-rhc";
import { ui } from "@clerk/ui/no-rhc";
import type { AuthClient, AuthState } from "./auth-client";

export async function createClerkClient(
  onState: (state: AuthState) => void,
): Promise<AuthClient> {
  const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY ?? "";
  if (!publishableKey) {
    throw new Error("Missing Clerk publishable key");
  }

  const clerk = new Clerk(publishableKey);
  let disposed = false;

  const sync = () => {
    if (disposed) return;
    const user = clerk.user;
    const session = clerk.session;
    onState({
      sessionId: session?.id ?? null,
      user: user
        ? {
            id: user.id,
            fullName: user.fullName ?? null,
            email:
              user.primaryEmailAddress?.emailAddress ??
              user.emailAddresses[0]?.emailAddress ??
              "",
            imageUrl: user.imageUrl ?? "",
          }
        : null,
    });
  };

  await clerk.load({ ui });
  const unsubscribe = clerk.addListener(sync);
  sync();

  return {
    signIn: () => {
      if (!disposed) clerk.openSignIn();
    },
    signOut: async () => {
      if (!disposed) await clerk.signOut();
    },
    getToken: async (forceRefresh) => {
      if (disposed) return null;
      return (
        (await clerk.session?.getToken({
          template: "convex",
          skipCache: forceRefresh,
        })) ?? null
      );
    },
    dispose: () => {
      disposed = true;
      unsubscribe();
    },
  };
}
