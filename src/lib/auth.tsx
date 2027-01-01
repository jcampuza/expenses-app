import {
  createContext,
  createEffect,
  createSignal,
  onSettled,
  Show,
  useContext,
  type Accessor,
  type ParentProps,
} from "solid-js";
import { useConvex, useConvexAuth, useConvexAuthStatus } from "@/lib/convex";
import { workosPreviewClientId } from "../../shared/workos-preview";
import type { AuthClient, AuthState } from "./auth-client";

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

  onSettled(() => {
    let disposed = false;

    const onState = (next: AuthState) => {
      if (!disposed) setState(next);
    };

    const load = async () => {
      const workosClientId = workosPreviewClientId(
        import.meta.env.VITE_CONVEX_URL,
      );
      const nextClient = workosClientId
        ? await (
            await import("./workos")
          ).createWorkOSClient(workosClientId, onState)
        : await (await import("./clerk")).createClerkClient(onState);
      if (disposed) {
        nextClient.dispose();
        return;
      }
      setClient(nextClient);
    };

    void load().catch(() => {
      if (!disposed) setLoadFailed(true);
    });

    return () => {
      disposed = true;
      client()?.dispose();
    };
  });

  const resolveClient = () => {
    const current = client();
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
        {props.children}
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
