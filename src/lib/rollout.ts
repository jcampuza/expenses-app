import { ConvexClient } from "convex/browser";
import { api } from "../../convex/_generated/api";

export type RolloutMode = "clerk" | "pilot" | "workos";
export type RolloutState = {
  mode: RolloutMode;
  frozen: boolean;
};
export type AuthProviderName = "clerk" | "workos";

const pilotChoiceKey = "expensemate:workos-pilot";
export const inviteKey = "expensemate:pending-invite";
const callbackPath = /^\/callback\/?$/;

/** Browser choice only; Convex enforces the rollout mode and pilot eligibility. */
export function resolveAuthProvider(
  mode: RolloutMode,
  search: string,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
): AuthProviderName {
  const choice = new URLSearchParams(search).get("auth");
  if (mode !== "pilot" || choice === "clerk") {
    storage.removeItem(pilotChoiceKey);
    return mode === "workos" ? "workos" : "clerk";
  }

  if (choice === "workos") {
    storage.setItem(pilotChoiceKey, "workos");
    return "workos";
  }
  return storage.getItem(pilotChoiceKey) === "workos" ? "workos" : "clerk";
}

export function isAuthCallback(pathname = window.location.pathname): boolean {
  return callbackPath.test(pathname);
}

export function clearAuthCallback() {
  // The SDK may already have scrubbed the authorization code on success.
  const path = window.sessionStorage.getItem(inviteKey);
  window.sessionStorage.removeItem(inviteKey);
  window.history.replaceState(
    null,
    "",
    path?.startsWith("/invite/") ? path : "/",
  );
  window.sessionStorage.removeItem("workos:code-verifier");
}

function isRolloutState(value: unknown): value is RolloutState {
  if (!value || typeof value !== "object") return false;
  const { mode, frozen } = value as Partial<RolloutState>;
  return (
    (mode === "clerk" || mode === "pilot" || mode === "workos") &&
    typeof frozen === "boolean"
  );
}

export function subscribeRollout(
  convexUrl: string,
  onState: (state: RolloutState) => void,
  onError: (error: Error) => void,
): () => void {
  let closed = false;
  let unsubscribe: (() => void) | undefined;

  try {
    const client = new ConvexClient(convexUrl);
    const subscription = client.onUpdate(
      api.rollout.current,
      {},
      (value) => {
        if (closed) return;
        if (!isRolloutState(value)) {
          onError(new Error("Invalid rollout state"));
          return;
        }
        onState({ mode: value.mode, frozen: value.frozen });
      },
      (error) => {
        if (!closed) onError(error);
      },
    );
    unsubscribe = () => {
      subscription.unsubscribe();
      void client.close();
    };
  } catch (error) {
    onError(error instanceof Error ? error : new Error("Rollout unavailable"));
  }

  return () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
  };
}
