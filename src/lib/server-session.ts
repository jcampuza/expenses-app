import type { AuthClient, AuthState } from "./auth-client";
import { clearAuthCallback, inviteKey, isAuthCallback } from "./auth-callback";

type Session = AuthState & { accessToken: string };

async function post(action: "login" | "logout" | "session" | "refresh") {
  const send = () =>
    fetch(`/api/auth?action=${action}`, {
      method: "POST",
      headers: { "X-ExpenseMate": "1" },
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
    });
  // Serialize cookie rotation across tabs, including sign-out.
  const response = navigator.locks
    ? await navigator.locks.request("expensemate-session", send)
    : await send();
  if (!response.ok && response.status !== 401)
    throw new Error("Authentication service unavailable");
  return response;
}

export async function createServerSession(
  onState: (state: AuthState) => void,
): Promise<AuthClient> {
  let disposed = false;
  let current: Session | null = null;
  const callback = isAuthCallback();
  if (callback) clearAuthCallback();
  const channel = new BroadcastChannel("expensemate-session");
  function update(value: Session | null) {
    const previous = current;
    current = value;
    // Convex requests a fresh token on auth setup. Publishing token-only
    // rotations as new sign-ins can restart setup on every response.
    if (
      previous &&
      value &&
      previous.sessionId === value.sessionId &&
      previous.user?.id === value.user?.id &&
      previous.user?.email === value.user?.email &&
      previous.user?.fullName === value.user?.fullName &&
      previous.user?.imageUrl === value.user?.imageUrl
    )
      return;
    onState({ sessionId: value?.sessionId ?? null, user: value?.user ?? null });
  }
  async function load(force: boolean) {
    const response = await post(force ? "refresh" : "session");
    if (response.status === 401) return null;
    return (await response.json()) as Session;
  }
  try {
    update(await load(false));
  } catch (error) {
    channel.close();
    throw error;
  }
  if (callback) channel.postMessage("changed");
  channel.onmessage = () => {
    if (!disposed) location.reload();
  };
  return {
    signIn() {
      sessionStorage.setItem(inviteKey, location.pathname);
      void post("login")
        .then(async (response) => {
          const { url } = await response.json();
          if (!disposed) location.assign(url);
        })
        .catch(() => window.alert("Sign-in is unavailable. Please try again."));
    },
    async signOut() {
      const response = await post("logout");
      if (disposed) return;
      update(null);
      channel.postMessage("changed");
      const { url } = await response.json();
      location.assign(url);
    },
    async getToken(forceRefresh) {
      if (disposed || !current) return null;
      if (!forceRefresh) return current.accessToken;
      const previous = current.sessionId;
      const next = await load(true);
      if (disposed || current?.sessionId !== previous) return null;
      update(next);
      return next?.sessionId === previous ? (next?.accessToken ?? null) : null;
    },
    dispose() {
      disposed = true;
      current = null;
      channel.close();
    },
  };
}
