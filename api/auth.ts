import {
  WorkOS,
  OauthException,
  type AuthenticationResponse,
} from "@workos-inc/node";
import { sealData } from "iron-session";
import { createHmac } from "node:crypto";
import { previewUrl, workosClientId } from "../shared/workos.js";

const sessionKey = "__Host-expensemate";
const flowKey = "__Host-expensemate-flow";
const sessionLifetime = 7 * 24 * 60 * 60;

function authConfig(url: URL) {
  if (url.protocol !== "https:") return;
  if (process.env.VERCEL_ENV === "preview") {
    const hosts = [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL];
    const password = process.env.WORKOS_PREVIEW_COOKIE_PASSWORD;
    if (
      !hosts.includes(url.host) ||
      !/^expenses-[a-z0-9-]+-jcampuzas-projects\.vercel\.app$/.test(url.host) ||
      !password ||
      password.length < 32 ||
      process.env.WORKOS_API_KEY
    )
      return;
    // PKCE public client: preview code never needs a WorkOS API key.
    return {
      origin: url.origin,
      clientId: workosClientId(previewUrl),
      cookiePassword: createHmac("sha256", password)
        .update(url.origin)
        .digest("hex"),
      key: undefined,
    };
  }
  const origin = process.env.WORKOS_APP_ORIGIN;
  const clientId = process.env.WORKOS_CLIENT_ID;
  const key = process.env.WORKOS_API_KEY;
  const cookiePassword = process.env.WORKOS_COOKIE_PASSWORD;
  if (
    origin !== url.origin ||
    !clientId ||
    !key ||
    !cookiePassword ||
    cookiePassword.length < 32
  )
    return;
  return { origin, clientId, key, cookiePassword };
}

// The Node SDK requires an API key for automatic sealing. In public-client
// mode seal the same session fields using the AuthKit iron-session format.
function sealPreview(
  {
    accessToken,
    refreshToken,
    user,
    organizationId,
    authenticationMethod,
    impersonator,
  }: AuthenticationResponse,
  password: string,
) {
  return sealData(
    {
      accessToken,
      refreshToken,
      user,
      organizationId,
      authenticationMethod,
      impersonator,
    },
    { password, ttl: sessionLifetime },
  );
}

async function rotatePreview(
  auth: WorkOS["userManagement"],
  sessionData: string,
  cookiePassword: string,
  clientId: string,
) {
  const previous = await auth.getSessionFromCookie({
    sessionData,
    cookiePassword,
  });
  if (!previous?.refreshToken)
    return { authenticated: false, retryable: false } as const;
  try {
    const response = await auth.authenticateWithRefreshToken({
      clientId,
      refreshToken: previous.refreshToken,
      organizationId: previous.organizationId,
    });
    return {
      authenticated: true,
      sealedSession: await sealPreview(response, cookiePassword),
    } as const;
  } catch (error) {
    return {
      authenticated: false,
      retryable: !(
        error instanceof OauthException && error.error === "invalid_grant"
      ),
    } as const;
  }
}

// The client only receives a short-lived access token for Convex. The sealed
// session (including the rotating refresh token) stays in a host-only cookie.
export async function handleAuth(request: Request) {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  });
  const fail = (status: number) => new Response(null, { status, headers });
  const json = (body: unknown) => Response.json(body, { headers });
  const cookie = (name: string) =>
    request.headers
      .get("cookie")
      ?.split(/;\s*/)
      .find((part) => part.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  const set = (name: string, value: string, seconds: number) => {
    const line = `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
    if (Buffer.byteLength(line) > 4096)
      throw new Error("Session exceeds browser cookie limit");
    headers.append("Set-Cookie", line);
  };
  const url = new URL(request.url);
  const config = authConfig(url);
  if (!config) return fail(404);
  const { origin, clientId, key, cookiePassword } = config;

  try {
    const auth = new WorkOS({ apiKey: key, clientId }).userManagement;
    if (request.method === "GET") {
      const flow = cookie(flowKey);
      if (!flow) return fail(400);
      const [state, codeVerifier] = flow.split(".");
      if (!state || !codeVerifier || url.searchParams.get("state") !== state)
        return fail(400);
      set(flowKey, "", 0);
      const code = url.searchParams.get("code");
      if (code) {
        const response = await auth.authenticateWithCode({
          clientId,
          code,
          codeVerifier,
          session: key ? { sealSession: true, cookiePassword } : undefined,
        });
        const sealedSession = key
          ? response.sealedSession
          : await sealPreview(response, cookiePassword);
        if (!sealedSession) return fail(502);
        set(sessionKey, sealedSession, sessionLifetime);
      }
      headers.set("Location", `${origin}/callback`);
      return new Response(null, { status: 303, headers });
    }
    if (request.method !== "POST") return fail(405);
    if (
      request.headers.get("origin") !== origin ||
      request.headers.get("x-expensemate") !== "1"
    )
      return fail(403);
    const action = url.searchParams.get("action");
    if (action === "login") {
      const flow = await auth.getAuthorizationUrlWithPKCE({
        provider: "authkit",
        maxAge: 0,
        clientId,
        redirectUri: `${origin}/api/auth`,
      });
      set(flowKey, `${flow.state}.${flow.codeVerifier}`, 600);
      return json({ url: flow.url });
    }
    const sessionData = cookie(sessionKey);
    if (action === "logout") {
      set(sessionKey, "", 0);
      set(flowKey, "", 0);
      if (!sessionData) return json({ url: origin });
      const session = auth.loadSealedSession({ sessionData, cookiePassword });
      return json({ url: await session.getLogoutUrl({ returnTo: origin }) });
    }
    if (action !== "session" && action !== "refresh") return fail(400);
    if (!sessionData) return fail(401);
    const session = auth.loadSealedSession({ sessionData, cookiePassword });
    let result = await session.authenticate();
    if (action === "refresh" || !result.authenticated) {
      const refreshed = key
        ? await session.refresh()
        : await rotatePreview(auth, sessionData, cookiePassword, clientId);
      if (!refreshed.authenticated) {
        if (refreshed.retryable) return fail(503);
        set(sessionKey, "", 0);
        return fail(401);
      }
      if (!refreshed.sealedSession) return fail(502);
      result = await auth
        .loadSealedSession({
          sessionData: refreshed.sealedSession,
          cookiePassword,
        })
        .authenticate();
      if (!result.authenticated) return fail(502);
      set(sessionKey, refreshed.sealedSession, sessionLifetime);
    }
    const { accessToken, sessionId, user } = result;
    return json({
      accessToken,
      sessionId,
      user: {
        id: user.id,
        email: user.email,
        fullName:
          [user.firstName, user.lastName].filter(Boolean).join(" ") || null,
        imageUrl: user.profilePictureUrl ?? "",
      },
    });
  } catch {
    // Never serialize SDK errors containing credentials or callback details.
    return fail(502);
  }
}

export default { fetch: handleAuth };
