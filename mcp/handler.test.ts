// @vitest-environment node
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, expect, test, vi } from "vitest";
import {
  balanceApi,
  chatGPTClient,
  createApi,
  exchangeClient,
  gateway,
  issuer,
  resource,
  scope,
  verifyUser,
} from "../shared/mcp";
import { handleMcp, summarize } from "./handler";

const pair = await generateKeyPair("RS256");
const jwk = await exportJWK(pair.publicKey);
const secret = "test-secret";
const sign = (audience: string, claims: Record<string, unknown> = {}) =>
  new SignJWT({
    sid: "test",
    client_id: "test-client",
    sub: "user_test",
    scope,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime("5m")
    .sign(pair.privateKey);

function request(
  token?: string,
  origin?: string,
  params: { name: string; arguments: object } = {
    name: "get_balance",
    arguments: {},
  },
) {
  return new Request(resource, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(origin && { Origin: origin }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params,
    }),
  });
}

function mockProvider() {
  vi.stubEnv("MCP_EXCHANGE_SECRET", secret);
  const outbound = vi.fn(async (url: URL | string, init?: RequestInit) => {
    if (String(url) === `${issuer}/oauth2/jwks`)
      return Response.json({ keys: [jwk] });
    if (String(url) === `${issuer}/oauth2/token`)
      return Response.json({ access_token: "delegated-token" });
    if (String(url) === createApi) return Response.json("changed");
    if (
      String(url) === balanceApi &&
      new Headers(init?.headers).get("authorization") ===
        "Bearer delegated-token"
    )
      return Response.json(
        init?.method === "POST"
          ? { expenses: [], next: null }
          : [{ name: "Robin", totalBalance: -29.105 }],
      );
    throw new Error("Unexpected outbound request");
  });
  vi.stubGlobal("fetch", outbound);
  return outbound;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test("exposes discovery only on the staging origin and challenges anonymous clients", async () => {
  vi.stubEnv("MCP_EXCHANGE_SECRET", "");
  expect((await handleMcp(request())).status).toBe(404);
  mockProvider();
  expect(
    (await handleMcp(new Request("https://www.expensemate.fyi/mcp"))).status,
  ).toBe(404);
  const auth = await handleMcp(request());
  expect(auth.status).toBe(401);
  const metadata = `${gateway}/.well-known/oauth-protected-resource/mcp`;
  expect(auth.headers.get("WWW-Authenticate")).toContain(metadata);
  expect(await (await handleMcp(new Request(metadata))).json()).toMatchObject({
    resource,
    authorization_servers: [issuer],
  });
});

test("rejects cross-origin requests, wrong audience, agents, and missing scopes before exchange", async () => {
  const outbound = mockProvider();
  expect(
    (await handleMcp(request(undefined, "https://example.org"))).status,
  ).toBe(403);
  expect((await handleMcp(request(await sign(balanceApi)))).status).toBe(401);
  expect(
    (
      await handleMcp(
        request(await sign(resource, { sub_profile: "ai_agent" })),
      )
    ).status,
  ).toBe(401);
  expect(
    (await handleMcp(request(await sign(resource, { scope: "openid" }))))
      .status,
  ).toBe(403);
  expect(
    outbound.mock.calls.every(([url]) => String(url).endsWith("/jwks")),
  ).toBe(true);
});

test("the balance API requires a single exchange by our gateway", async () => {
  mockProvider();
  const actor = { sub: exchangeClient };
  for (const act of [undefined, { sub: "different" }, { ...actor, act: actor }])
    expect(
      await verifyUser(request(await sign(balanceApi, { act })), balanceApi),
    ).toBeNull();
  expect(
    await verifyUser(
      request(await sign(balanceApi, { act: actor })),
      balanceApi,
    ),
  ).toMatchObject({ subject: "user_test", allowed: true });
});

test("the tool exchanges the caller token and sends only the delegated token to Convex", async () => {
  const outbound = mockProvider();
  const token = await sign(resource);
  const response = await handleMcp(request(token));
  const body = await response.text();
  expect(body).toContain("29.11");
  expect(body).toContain("you_owe");
  expect(body).not.toContain(token);
  const params = outbound.mock.calls.find(([url]) =>
    String(url).endsWith("/token"),
  )?.[1]?.body as URLSearchParams;
  expect(params.get("resource")).toBe(balanceApi);
  expect(params.get("subject_token")).toBe(token);
  expect(outbound.mock.calls.at(-1)?.[0]).toBe(balanceApi);
});

test("only ChatGPT can invoke search and only validated filters reach the delegated API", async () => {
  const outbound = mockProvider();
  const args = { person: "Robin", payer: "theirs", search: "dinner" };
  const invoke = async (client_id: string, input: object) =>
    (
      await handleMcp(
        request(await sign(resource, { client_id }), undefined, {
          name: "search_expenses",
          arguments: input,
        }),
      )
    ).text();
  await invoke("other", args);
  await invoke(chatGPTClient, { ...args, limit: 100 });
  expect(
    outbound.mock.calls.filter(([url]) => url === balanceApi),
  ).toHaveLength(0);
  expect(await invoke(chatGPTClient, args)).toContain("expenses");
  const [url, init] = outbound.mock.calls.at(-1)!;
  expect(url).toBe(balanceApi);
  expect(init?.method).toBe("POST");
  if (typeof init?.body !== "string") throw new Error("Missing JSON input");
  expect(JSON.parse(init.body)).toEqual(args);
  expect(new Headers(init?.headers).get("authorization")).toBe(
    "Bearer delegated-token",
  );
});

test("creation requires explicit confirmation and exchanges for its own audience", async () => {
  const outbound = mockProvider();
  const token = await sign(resource, { client_id: chatGPTClient });
  const draft = {
    person: "Robin",
    name: "Coffee",
    date: "2026-12-01",
    payer: "mine",
    splitEqually: true,
    totalUSD: 3,
    previewToken: `1800000000000.1.${"a".repeat(43)}`,
  };
  const invoke = async (args: object) =>
    (
      await handleMcp(
        request(token, undefined, { name: "add_expense", arguments: args }),
      )
    ).text();
  await invoke(draft);
  await invoke({ ...draft, confirmed: false });
  expect(outbound.mock.calls.some(([url]) => url === createApi)).toBe(false);
  expect(await invoke({ ...draft, confirmed: true })).toContain(
    "history changed",
  );
  const [url, init] = outbound.mock.calls.at(-1)!;
  expect(url).toBe(createApi);
  expect(new Headers(init?.headers).get("X-Expense-Operation")).toBe("add");
  const body = outbound.mock.calls.at(-2)?.[1]?.body;
  if (!(body instanceof URLSearchParams))
    throw new Error("Missing token exchange");
  expect(body.get("resource")).toBe(createApi);
  await expect(
    verifyUser(
      request(await sign(balanceApi, { act: { sub: exchangeClient } })),
      createApi,
    ),
  ).rejects.toThrow();
});

test("unavailable ledgers do not hide other balances or look settled", () => {
  expect(
    summarize([
      { name: "A", totalBalance: null },
      { name: "B", totalBalance: -10 },
    ]),
  ).toEqual({
    balances: [
      { name: "A", amountUSD: null, direction: "unavailable" },
      { name: "B", amountUSD: 10, direction: "you_owe" },
    ],
  });
});

test("ambiguous names, unknown names and rounded balances", () => {
  const data = [
    { name: "Robin", totalBalance: 29.105 },
    { name: "Robin", totalBalance: 0 },
  ];
  expect(summarize(data, "robin")).toBeNull();
  expect(summarize(data, "Taylor")).toBeNull();
  expect(summarize(data)).toEqual({
    balances: [
      { name: "Robin", amountUSD: 29.11, direction: "owed_to_you" },
      { name: "Robin", amountUSD: 0, direction: "settled" },
    ],
  });
});
