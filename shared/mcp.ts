import { createRemoteJWKSet, jwtVerify } from "jose";
import { mcpTrialUrl } from "./workos.js";

// Isolated staging resources. Neither audience is valid for the web app.
export const gateway = "https://expensemate-mcp-staging.vercel.app";
export const resource = `${gateway}/mcp`;
export const balanceApi = `${mcpTrialUrl.replace(".cloud", ".site")}/balances`;
export const createApi = new URL("/expenses", balanceApi).href;
export const issuer = "https://silky-nebula-42-staging.authkit.app";
export const exchangeClient = "client_01MB9K9JTR9X6WS9W0ZS4CXB73";
export const scope = "balances:read";
export const chatGPTClient = "https://chatgpt.com/oauth/client.json";

const keys = createRemoteJWKSet(new URL(`${issuer}/oauth2/jwks`));

export async function verifyUser(request: Request, audience: string) {
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer ([\w.-]+)$/i)?.[1];
  if (!token) return null;
  const { payload } = await jwtVerify(token, keys, {
    issuer,
    audience,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "sid", "client_id", "sub"],
  });
  if (!payload.sub?.startsWith("user_") || payload.sub_profile === "ai_agent")
    return null;
  const actor = payload.act as { sub?: string; act?: unknown } | undefined;
  if (
    audience === balanceApi || audience === createApi
      ? actor?.sub !== exchangeClient || actor.act
      : actor !== undefined
  )
    return null;
  if (typeof payload.sid !== "string" || !payload.sid) return null;
  return {
    token,
    subject: payload.sub,
    clientId: payload.client_id,
    sessionId: payload.sid,
    allowed:
      typeof payload.scope === "string" &&
      payload.scope.split(" ").includes(scope),
  };
}
