import {
  createClient,
  getClaims,
  LoginRequiredError,
  NoSessionError,
} from "@workos-inc/authkit-js";
import type { AuthClient, AuthState } from "./auth-client";

const inviteKey = "expensemate:pending-invite";

export async function createWorkOSClient(
  clientId: string,
  onState: (state: AuthState) => void,
  devMode: boolean,
): Promise<AuthClient> {
  const callback = /^\/callback\/?$/.test(location.pathname);
  let stopped = false;
  const signedOut = () => {
    if (stopped) return;
    stopped = true;
    onState({ sessionId: null, user: null });
  };
  const client = await createClient(clientId, {
    devMode,
    redirectUri: `${location.origin}/callback`,
    onRefresh({ accessToken, user }) {
      if (stopped) return;
      onState({
        sessionId: getClaims(accessToken).sid,
        user: {
          id: user.id,
          fullName:
            [user.firstName, user.lastName].filter(Boolean).join(" ") || null,
          email: user.email,
          imageUrl: user.profilePictureUrl ?? "",
        },
      });
    },
    onRefreshFailure: signedOut,
  });

  if (callback) {
    const path = sessionStorage.getItem(inviteKey);
    sessionStorage.removeItem(inviteKey);
    history.replaceState(null, "", path?.startsWith("/invite/") ? path : "/");
  }
  if (!client.getUser()) onState({ sessionId: null, user: null });

  function handleStorage(event: StorageEvent) {
    if (event.key === `workos:refresh-token:${clientId}` && !event.newValue) {
      signedOut();
      client.dispose();
    }
  }
  window.addEventListener("storage", handleStorage);

  return {
    signIn() {
      sessionStorage.setItem(inviteKey, location.pathname);
      void client.signIn();
    },
    async signOut() {
      try {
        client.signOut({ returnTo: location.origin });
      } catch (error) {
        if (!(error instanceof NoSessionError)) throw error;
      } finally {
        signedOut();
      }
    },
    async getToken(forceRefresh) {
      if (stopped || !client.getUser()) return null;
      try {
        const token = await client.getAccessToken({ forceRefresh });
        return stopped ? null : token;
      } catch (error) {
        if (stopped || error instanceof LoginRequiredError) return null;
        throw error;
      }
    },
    dispose() {
      stopped = true;
      window.removeEventListener("storage", handleStorage);
      client.dispose();
    },
  };
}
