import {
  createContext,
  createEffect,
  createSignal,
  onSettled,
  untrack,
  Show,
  useContext,
  type Accessor,
  type ParentProps,
} from "solid-js";
import { useConvex, useConvexAuth, useConvexAuthStatus } from "@/lib/convex";
import {
  dualClientId,
  rehearsalUrl,
  workosPreviewClientId,
} from "../../shared/workos-preview";
import type { AuthClient, AuthState } from "./auth-client";
import {
  clearAuthCallback,
  isAuthCallback,
  resolveAuthProvider,
  subscribeRollout,
  type AuthProviderName,
  type RolloutMode,
  type RolloutState,
} from "./rollout";

const signedOutState: AuthState = {
  sessionId: null,
  user: null,
};

const AuthContext = createContext<{
  state: Accessor<AuthState>;
  client: Accessor<AuthClient>;
}>();

export function AuthProvider(props: ParentProps) {
  const [state, setState] = createSignal<AuthState>(signedOutState);
  const [client, setClient] = createSignal<AuthClient | null>(null);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const [frozen, setFrozen] = createSignal(false);
  const [reloadRequired, setReloadRequired] = createSignal(false);
  const [workosPilot, setWorkosPilot] = createSignal(false);
  const [confirmAccount, setConfirmAccount] = createSignal(false);

  onSettled(() => {
    let disposed = false;
    let loaded: AuthClient | undefined;
    let stopRollout: (() => void) | undefined;

    const onState = (next: AuthState) => {
      if (disposed || reloadRequired()) return;
      // Confirm the pilot account or an unexpected in-place account switch.
      const previous = untrack(state);
      if (dualId && next.sessionId !== previous.sessionId) {
        setConfirmAccount(
          !!next.sessionId &&
            (untrack(workosPilot) ||
              (!!previous.user && previous.user.id !== next.user?.id)),
        );
      }
      setState(next);
    };

    const convexUrl = import.meta.env.VITE_CONVEX_URL;
    const previewClientId = workosPreviewClientId(convexUrl);
    const dualId = dualClientId(convexUrl);
    const loadClient = async (workosClientId: string | null) => {
      if (dualId && !workosClientId && isAuthCallback()) clearAuthCallback();

      try {
        let nextClient: AuthClient;
        if (workosClientId && !previewClientId && convexUrl !== rehearsalUrl) {
          const { createServerSession } = await import("./server-session");
          if (disposed || reloadRequired()) return;
          nextClient = await createServerSession(onState);
        } else if (workosClientId) {
          const { createWorkOSClient } = await import("./workos");
          if (disposed || reloadRequired()) return;
          nextClient = await createWorkOSClient(workosClientId, onState, true);
        } else {
          const { createClerkClient } = await import("./clerk");
          if (disposed || reloadRequired()) return;
          nextClient = await createClerkClient(onState);
        }
        if (disposed || reloadRequired()) {
          nextClient.dispose();
          return;
        }
        loaded = nextClient;
        setClient(nextClient);
      } catch {
        if (isAuthCallback()) clearAuthCallback();
        if (!disposed && !reloadRequired()) setLoadFailed(true);
      }
    };

    const unloadForReload = (failed = false) => {
      if (disposed || reloadRequired()) return;
      if (isAuthCallback()) clearAuthCallback();
      setLoadFailed(failed);
      setReloadRequired(true);
      stopRollout?.();
      loaded?.dispose();
      loaded = undefined;
      setState(signedOutState);
    };

    if (!dualId) {
      void loadClient(previewClientId);
    } else {
      let initial: { mode: RolloutMode; provider: AuthProviderName } | null =
        null;

      const handleRollout = (rollout: RolloutState) => {
        if (disposed || reloadRequired()) return;

        let provider: AuthProviderName;
        try {
          provider = resolveAuthProvider(
            rollout.mode,
            window.location.search,
            window.sessionStorage,
          );
        } catch {
          unloadForReload(true);
          return;
        }

        if (!initial) {
          initial = { mode: rollout.mode, provider };
          setFrozen(rollout.frozen);
          setWorkosPilot(rollout.mode === "pilot" && provider === "workos");
          void loadClient(provider === "workos" ? dualId : null);
          return;
        }

        if (initial.mode !== rollout.mode || initial.provider !== provider) {
          unloadForReload();
          return;
        }
        setFrozen(rollout.frozen);
      };

      stopRollout = subscribeRollout(convexUrl, handleRollout, () =>
        unloadForReload(true),
      );
    }

    return () => {
      disposed = true;
      stopRollout?.();
      loaded?.dispose();
    };
  });

  const resolveClient = () => {
    // A provider switch unmounts this subtree and requires a page reload.
    const current = untrack(client);
    if (!current) throw new Error("Auth client is not ready");
    return current;
  };

  return (
    <AuthContext
      value={{
        state,
        client: resolveClient,
      }}
    >
      <Show
        when={!reloadRequired()}
        fallback={
          <div
            role="alert"
            class="relative container mx-auto flex grow flex-col items-center gap-4 p-12 text-center"
          >
            <p>
              {loadFailed()
                ? "We couldn't verify your sign-in options. Reload to try again."
                : "Sign-in options changed. Reload to continue."}
            </p>
            <button
              type="button"
              class="underline"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
          </div>
        }
      >
        <>
          <Show when={workosPilot() && (!state().sessionId || loadFailed())}>
            <a href="?auth=clerk" class="block text-center underline">
              Return to Clerk sign-in
            </a>
          </Show>
          <Show when={frozen()}>
            <div
              role="status"
              class="fixed inset-x-0 bottom-0 z-50 border-t bg-accent p-3 text-center text-sm text-accent-foreground"
            >
              Read-only during maintenance. You can view expenses, but changes
              are temporarily disabled.
            </div>
          </Show>
          <Show
            when={client()}
            fallback={
              <div class="relative container mx-auto flex grow flex-col items-center p-12">
                <Show
                  when={loadFailed()}
                  fallback={
                    <div class="h-10 w-10 animate-spin rounded-full border-2 border-primary border-t-transparent" />
                  }
                >
                  <p role="alert">
                    We couldn't load sign-in. Please reload and try again.
                  </p>
                  <button
                    type="button"
                    class="mt-4 underline"
                    onClick={() => window.location.reload()}
                  >
                    Reload
                  </button>
                </Show>
              </div>
            }
          >
            <Show
              when={!confirmAccount()}
              fallback={
                <div class="container mx-auto flex grow flex-col items-center gap-4 p-12 text-center">
                  <p>
                    Continue as{" "}
                    {state().user?.email ||
                      state().user?.fullName ||
                      "the signed-in user"}
                    ?
                  </p>
                  <button
                    type="button"
                    class="underline"
                    onClick={() => setConfirmAccount(false)}
                  >
                    Continue
                  </button>
                  <button
                    type="button"
                    class="underline"
                    onClick={() => void resolveClient().signOut()}
                  >
                    Sign out
                  </button>
                </div>
              }
            >
              {props.children}
            </Show>
          </Show>
        </>
      </Show>
    </AuthContext>
  );
}

export function useAuthState() {
  return useContext(AuthContext).state;
}

function useAuthClient() {
  return useContext(AuthContext).client();
}

export function useUser() {
  const state = useAuthState();
  return { user: () => state().user };
}

export function useAuth() {
  const client = useAuthClient();
  return { signOut: client.signOut };
}

export function ConvexAuth(props: ParentProps) {
  const client = useAuthClient();
  const authState = useAuthState();
  const convex = useConvex();
  const convexAuth = useConvexAuth();
  const { setAuthenticated } = useConvexAuthStatus();

  createEffect(
    () => authState().sessionId,
    (sessionId) => {
      if (!sessionId) {
        convex.setAuth(
          async () => null,
          () => {
            setAuthenticated(false);
          },
        );
        setAuthenticated(false);
        return;
      }

      let cancelled = false;
      if (!convexAuth.isAuthenticated()) {
        setAuthenticated(null);
      }

      convex.setAuth(
        ({ forceRefreshToken }) => client.getToken(forceRefreshToken),
        (isAuthenticated) => {
          if (!cancelled) setAuthenticated(isAuthenticated);
        },
      );

      return () => {
        cancelled = true;
      };
    },
  );

  return <>{props.children}</>;
}

export function SignInButton(
  props: ParentProps<{
    class?: string;
  }>,
) {
  const client = useAuthClient();
  return (
    <span class={props.class ?? "contents"} onClick={() => client.signIn()}>
      {props.children}
    </span>
  );
}

export function SignedIn(props: ParentProps) {
  const state = useAuthState();
  return <Show when={state().sessionId}>{props.children}</Show>;
}

export function SignedOut(props: ParentProps) {
  const state = useAuthState();
  return <Show when={state().sessionId === null}>{props.children}</Show>;
}
