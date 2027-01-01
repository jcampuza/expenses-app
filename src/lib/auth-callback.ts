import { pendingAuthPath } from "./mcp";

export const inviteKey = "expensemate:pending-invite";
const callbackPath = /^\/callback\/?$/;

export function isAuthCallback(pathname = window.location.pathname): boolean {
  return callbackPath.test(pathname);
}

export function rememberPendingPath() {
  const path = pendingAuthPath(
    window.location.pathname,
    window.location.search,
  );
  if (path) window.sessionStorage.setItem(inviteKey, path);
  else window.sessionStorage.removeItem(inviteKey);
}

function storedPendingPath() {
  const stored = window.sessionStorage.getItem(inviteKey);
  if (!stored?.startsWith("/")) return null;
  try {
    const url = new URL(stored, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    return pendingAuthPath(url.pathname, url.search);
  } catch {
    return null;
  }
}

export function clearAuthCallback() {
  // The SDK may already have scrubbed the authorization code on success.
  const path = storedPendingPath();
  window.sessionStorage.removeItem(inviteKey);
  window.history.replaceState(null, "", path ?? "/");
  window.sessionStorage.removeItem("workos:code-verifier");
}
