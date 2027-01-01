/// <reference types="vite/client" />
import mcpTest from "@convex-dev/mcp/test";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { previewUrl, productionUrl } from "../shared/workos";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const site = previewUrl.replace(".cloud", ".site");
const consent = "https://example.org/connect";

function setup() {
  vi.stubEnv("CONVEX_CLOUD_URL", previewUrl);
  vi.stubEnv("CONVEX_SITE_URL", site);
  vi.stubEnv("MCP_CONSENT_URL", consent);
  const t = convexTest(schema, import.meta.glob("./**/*.ts"));
  mcpTest.register(t);
  return t;
}

afterEach(() => vi.unstubAllEnvs());

test("MCP authorizes one account, reads the dashboard balance and revokes access", async () => {
  const t = setup();
  const alice = t.withIdentity({ subject: "alice", name: "Alice" });
  const bob = t.withIdentity({ subject: "bob", name: "Bob" });
  const { userId } = await alice.mutation(api.user.persist, {});
  const { userId: other } = await bob.mutation(api.user.persist, {});
  const connectionId = await t.run((ctx) =>
    ctx.db.insert("user_connections", {
      inviterUserId: userId,
      inviteeUserId: other,
      acceptedAt: "2026-01-01",
    }),
  );
  await alice.mutation(api.expenses.addExpense, {
    connectionId,
    paidBy: other,
    totalCost: 58.21,
    currency: "USD",
    splitEqually: true,
    name: "Dinner",
    date: "2026-01-01",
  });
  const rpc = (accessToken?: string, args = {}) =>
    t.fetch("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_balance", arguments: args },
      }),
    });
  const challenge = await rpc();
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain(
    "oauth-protected-resource",
  );
  const redirect_uri = "https://example.org/callback";
  const registration = await t.fetch("/mcp/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Test",
      redirect_uris: [redirect_uri],
    }),
  });
  const { client_id } = await registration.json();
  const resource = `${site}/mcp`;
  // RFC 7636 Appendix B test vector.
  const code_verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const request = async (scope: string) =>
    t.fetch(
      "/mcp/oauth/authorize?" +
        new URLSearchParams({
          client_id,
          resource,
          redirect_uri,
          response_type: "code",
          scope,
          code_challenge_method: "S256",
          code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        }),
    );
  expect((await request("expenses:write")).status).toBe(400);
  const location = (await request("balances:read")).headers.get("location")!;
  expect(location).toMatch(/^https:\/\/example.org\/connect\?request=mcp_req_/);
  const requestId = new URL(location).searchParams.get("request")!;
  const { redirectUrl } = await alice.action(api.mcp.authorize, {
    requestId,
    approve: true,
  });
  const code = new URL(redirectUrl!).searchParams.get("code")!;
  const exchange = async (fields: Record<string, string>) => {
    const response = await t.fetch("/mcp/oauth/token", {
      method: "POST",
      body: new URLSearchParams({ client_id, resource, ...fields }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const first = await exchange({
    grant_type: "authorization_code",
    code,
    code_verifier,
    redirect_uri,
  });
  const rotated = await exchange({
    grant_type: "refresh_token",
    refresh_token: first.refresh_token,
  });
  expect(rotated.refresh_token).not.toBe(first.refresh_token);
  const { result } = await (
    await rpc(rotated.access_token, { person: "Bob" })
  ).json();
  expect(result.structuredContent).toEqual({
    balances: [{ name: "Bob", amountUSD: 29.11, direction: "you_owe" }],
  });
  expect(
    (await (await rpc(rotated.access_token, { userId: other })).json()).result
      .isError,
  ).toBe(true);
  expect(await bob.query(api.mcp.listConnections, {})).toEqual([]);
  const [grant] = await alice.query(api.mcp.listConnections, {});
  expect(await bob.mutation(api.mcp.revokeConnection, { id: grant.id })).toBe(
    false,
  );
  expect(await alice.mutation(api.mcp.revokeConnection, { id: grant.id })).toBe(
    true,
  );
  expect((await rpc(rotated.access_token)).status).toBe(401);
});

test("the read permission and preview deployment are both required", async () => {
  const t = setup();
  const { userId } = await t
    .withIdentity({ subject: "tester" })
    .mutation(api.user.persist, {});
  const user = { userId, scopes: [], connectionId: "test" };
  await expect(t.query(internal.mcp.balances, { user })).rejects.toThrow(
    "Balance access unavailable",
  );
  vi.stubEnv("CONVEX_CLOUD_URL", productionUrl);
  await expect(
    t.query(internal.mcp.balances, {
      user: { ...user, scopes: ["balances:read"] },
    }),
  ).rejects.toThrow("Balance access unavailable");
});
