import { afterEach, beforeEach, expect, test } from "bun:test";
import { handleAuth } from "../../api/auth";
import { previewUrl, workosClientId } from "../../shared/workos";

const APP_ORIGIN = "https://expenses.test";
const CLIENT_ID = "client_synthetic_test";
const API_KEY = "sk_test_synthetic";
const COOKIE_PASSWORD = "synthetic-cookie-password-at-least-32-chars";
const SESSION_COOKIE = "__Host-expensemate";
const FLOW_COOKIE = "__Host-expensemate-flow";

const envKeys = [
  "VERCEL_ENV",
  "VERCEL_URL",
  "VERCEL_BRANCH_URL",
  "WORKOS_PREVIEW_COOKIE_PASSWORD",
  "WORKOS_APP_ORIGIN",
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_COOKIE_PASSWORD",
] as const;

const originalEnv = new Map<string, string | undefined>();

beforeEach(() => {
  originalEnv.clear();
  for (const key of envKeys) originalEnv.set(key, process.env[key]);
  delete process.env.VERCEL_ENV;
  process.env.WORKOS_APP_ORIGIN = APP_ORIGIN;
  process.env.WORKOS_CLIENT_ID = CLIENT_ID;
  process.env.WORKOS_API_KEY = API_KEY;
  process.env.WORKOS_COOKIE_PASSWORD = COOKIE_PASSWORD;
});

afterEach(() => {
  for (const key of envKeys) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv.clear();
});

type ParsedCookie = {
  value: string;
  attributes: Map<string, string>;
};

function parseSetCookies(response: Response) {
  const cookies = new Map<string, ParsedCookie>();
  for (const line of response.headers.getAll("Set-Cookie")) {
    const [pair, ...rawAttributes] = line.split(";").map((part) => part.trim());
    const separator = pair.indexOf("=");
    const attributes = new Map<string, string>();
    for (const attribute of rawAttributes) {
      const index = attribute.indexOf("=");
      if (index === -1) attributes.set(attribute.toLowerCase(), "");
      else {
        attributes.set(
          attribute.slice(0, index).toLowerCase(),
          attribute.slice(index + 1),
        );
      }
    }
    cookies.set(pair.slice(0, separator), {
      value: pair.slice(separator + 1),
      attributes,
    });
  }
  return cookies;
}

function csrfHeaders(overrides: Record<string, string> = {}) {
  return { origin: APP_ORIGIN, "x-expensemate": "1", ...overrides };
}

async function pkceChallenge(verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  let binary = "";
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

test("POST login starts PKCE and stores state and verifier in an HttpOnly cookie", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?action=login`, {
      method: "POST",
      headers: csrfHeaders(),
    }),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");

  const body = (await response.json()) as { url: string };
  const authorizationUrl = new URL(body.url);
  expect(authorizationUrl.pathname).toBe("/user_management/authorize");
  expect(authorizationUrl.searchParams.get("client_id")).toBe(CLIENT_ID);
  expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
    `${APP_ORIGIN}/api/auth`,
  );
  expect(authorizationUrl.searchParams.get("provider")).toBe("authkit");
  expect(authorizationUrl.searchParams.get("max_age")).toBe("0");
  expect(authorizationUrl.searchParams.get("response_type")).toBe("code");
  expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
    "S256",
  );
  const authorizationState = authorizationUrl.searchParams.get("state");
  const codeChallenge = authorizationUrl.searchParams.get("code_challenge");
  if (!authorizationState || !codeChallenge) {
    throw new Error("Expected state and code_challenge in authorization URL");
  }

  const cookies = parseSetCookies(response);
  const flow = cookies.get(FLOW_COOKIE);
  if (!flow) throw new Error("Expected a flow cookie");
  expect(flow.attributes.get("path")).toBe("/");
  expect(flow.attributes.has("httponly")).toBe(true);
  expect(flow.attributes.has("secure")).toBe(true);
  expect(flow.attributes.get("samesite")).toBe("Lax");
  expect(flow.attributes.get("max-age")).toBe("600");

  const [state, verifier] = flow.value.split(".");
  expect(state).toBe(authorizationState);
  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await pkceChallenge(verifier)).toBe(codeChallenge);
  expect(cookies.has(SESSION_COOKIE)).toBe(false);
});

test("preview PKCE accepts only the current deployment and branch, with staging credentials", async () => {
  const branch = "expenses-app-git-testing-jcampuzas-projects.vercel.app";
  const deployment = "expenses-app-abc123-jcampuzas-projects.vercel.app";
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_BRANCH_URL = branch;
  process.env.VERCEL_URL = deployment;
  process.env.WORKOS_PREVIEW_COOKIE_PASSWORD = COOKIE_PASSWORD;
  const login = (host: string, origin = `https://${host}`) =>
    handleAuth(
      new Request(`https://${host}/api/auth?action=login`, {
        method: "POST",
        headers: csrfHeaders({ origin }),
      }),
    );
  expect((await login(branch)).status).toBe(404);
  delete process.env.WORKOS_API_KEY;
  for (const host of [branch, deployment]) {
    const response = await login(host);
    expect(response.status).toBe(200);
    const url = new URL((await response.json()).url);
    expect(url.searchParams.get("redirect_uri")).toBe(
      `https://${host}/api/auth`,
    );
    expect(url.searchParams.get("client_id")).toBe(workosClientId(previewUrl));
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  }
  expect((await login(branch, `https://${deployment}`)).status).toBe(403);
  expect((await login(branch.replace("testing", "other"))).status).toBe(404);
  process.env.VERCEL_URL = "other.vercel.app";
  expect((await login("other.vercel.app")).status).toBe(404);
  delete process.env.WORKOS_PREVIEW_COOKIE_PASSWORD;
  expect((await login(branch)).status).toBe(404);
  process.env.VERCEL_ENV = "production";
  process.env.WORKOS_API_KEY = API_KEY;
  expect((await login(branch)).status).toBe(404);
});

test("GET callback rejects a missing flow cookie before exchanging a code", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?state=expected&code=ignored`),
  );

  expect(response.status).toBe(400);
  expect(response.headers.get("location")).toBeNull();
  expect(parseSetCookies(response).size).toBe(0);
});

test("GET callback rejects a mismatched state even when a code is present", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?state=wrong&code=ignored`, {
      headers: { cookie: `${FLOW_COOKIE}=expected.verifier` },
    }),
  );

  expect(response.status).toBe(400);
  expect(response.headers.get("location")).toBeNull();
  expect(parseSetCookies(response).size).toBe(0);
});

test("GET callback rejects malformed saved flow state", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?state=expected`, {
      headers: { cookie: `${FLOW_COOKIE}=expected` },
    }),
  );

  expect(response.status).toBe(400);
  expect(parseSetCookies(response).size).toBe(0);
});

test("GET callback with matching state and no code clears the flow cookie", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?state=expected`, {
      headers: { cookie: `${FLOW_COOKIE}=expected.verifier` },
    }),
  );

  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(`${APP_ORIGIN}/callback`);
  const cookies = parseSetCookies(response);
  const flow = cookies.get(FLOW_COOKIE);
  if (!flow) throw new Error("Expected a cleared flow cookie");
  expect(flow.value).toBe("");
  expect(flow.attributes.get("max-age")).toBe("0");
  expect(flow.attributes.get("path")).toBe("/");
  expect(cookies.has(SESSION_COOKIE)).toBe(false);
});

const misconfiguredCases: Array<{
  name: string;
  mutate: () => void;
  url?: string;
}> = [
  {
    name: "app origin is missing",
    mutate: () => delete process.env.WORKOS_APP_ORIGIN,
  },
  {
    name: "client id is missing",
    mutate: () => delete process.env.WORKOS_CLIENT_ID,
  },
  {
    name: "API key is missing",
    mutate: () => delete process.env.WORKOS_API_KEY,
  },
  {
    name: "cookie password is missing",
    mutate: () => delete process.env.WORKOS_COOKIE_PASSWORD,
  },
  {
    name: "cookie password is shorter than 32 characters",
    mutate: () => {
      process.env.WORKOS_COOKIE_PASSWORD = "x".repeat(31);
    },
  },
  {
    name: "request origin is not https",
    mutate: () => {
      process.env.WORKOS_APP_ORIGIN = "http://expenses.test";
    },
    url: "http://expenses.test/api/auth",
  },
  {
    name: "request origin differs from the configured origin",
    mutate: () => {},
    url: "https://other.test/api/auth",
  },
];

for (const {
  name,
  mutate,
  url = `${APP_ORIGIN}/api/auth`,
} of misconfiguredCases) {
  test(`returns 404 when ${name}`, async () => {
    mutate();
    const response = await handleAuth(new Request(url));

    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(parseSetCookies(response).size).toBe(0);
  });
}

const csrfCases: Array<{ name: string; headers: Record<string, string> }> = [
  {
    name: "missing origin header",
    headers: { "x-expensemate": "1" },
  },
  {
    name: "wrong origin header",
    headers: {
      origin: "https://attacker.test",
      "x-expensemate": "1",
    },
  },
  {
    name: "missing custom request header",
    headers: { origin: APP_ORIGIN },
  },
  {
    name: "wrong custom request header",
    headers: { origin: APP_ORIGIN, "x-expensemate": "0" },
  },
  {
    name: "both CSRF headers missing",
    headers: {},
  },
];

for (const { name, headers } of csrfCases) {
  test(`POST login rejects ${name} with 403`, async () => {
    const response = await handleAuth(
      new Request(`${APP_ORIGIN}/api/auth?action=login`, {
        method: "POST",
        headers,
      }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toBeNull();
    expect(parseSetCookies(response).size).toBe(0);
  });
}

test("POST logout without a session clears cookies and returns the app origin", async () => {
  const response = await handleAuth(
    new Request(`${APP_ORIGIN}/api/auth?action=logout`, {
      method: "POST",
      headers: csrfHeaders(),
    }),
  );

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ url: APP_ORIGIN });

  const cookies = parseSetCookies(response);
  for (const name of [SESSION_COOKIE, FLOW_COOKIE]) {
    const cookie = cookies.get(name);
    if (!cookie) throw new Error(`Expected cleared ${name} cookie`);
    expect(cookie.value).toBe("");
    expect(cookie.attributes.get("path")).toBe("/");
    expect(cookie.attributes.has("httponly")).toBe(true);
    expect(cookie.attributes.has("secure")).toBe(true);
    expect(cookie.attributes.get("samesite")).toBe("Lax");
    expect(cookie.attributes.get("max-age")).toBe("0");
  }
});
