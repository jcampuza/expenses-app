import { previewUrl } from "../../shared/workos";

const requestIdPattern = /^mcp_req_[A-Za-z0-9_-]{1,128}$/;

export function isMcpPreview() {
  return import.meta.env.VITE_CONVEX_URL === previewUrl;
}

export function validatedRequestId(value: string | null): string | null {
  return value && requestIdPattern.test(value) ? value : null;
}

export function connectPath(requestId: string | null): string | null {
  const id = validatedRequestId(requestId);
  if (!id) return null;
  return `/connect?${new URLSearchParams({ request: id }).toString()}`;
}

export function pendingAuthPath(
  pathname: string,
  search: string,
): string | null {
  if (pathname.startsWith("/invite/")) return pathname;
  if (pathname === "/connect") {
    return connectPath(new URLSearchParams(search).get("request"));
  }
  return null;
}
