export const inviteKey = "expensemate:pending-invite";
const callbackPath = /^\/callback\/?$/;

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
