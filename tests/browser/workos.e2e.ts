import { expect, test, type Page, type Route } from "@playwright/test";

const ORIGIN = "http://127.0.0.1:3180";
const CLIENT_ID = "client_test";
const USER_ID = "user_123";
const SESSION_ID = "session_123";
const CODE_VERIFIER = "test-code-verifier";
const IMAGE = "https://example.com/ada.png";
const FIXTURE = "tests/browser/workos.html";
const iat = Math.floor(Date.now() / 1000);
const b64 = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const TOKEN = `${b64({ alg: "HS256" })}.${b64({ sid: SESSION_ID, iat, exp: iat + 3600 })}.sig`;
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "POST, OPTIONS",
};
const ok = (route: Route, contentType: string, body: string) =>
  route.fulfill({ status: 200, headers: cors, contentType, body });
const authResponse = {
  user: {
    object: "user",
    id: USER_ID,
    email: "ada@example.com",
    first_name: "Ada",
    last_name: "Lovelace",
    profile_picture_url: IMAGE,
  },
  access_token: TOKEN,
  refresh_token: "refresh_123",
  authentication_method: "Password",
};

async function mockWorkOS(page: Page) {
  const seen: Record<string, URL | Record<string, unknown> | undefined> = {};
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === ORIGIN) {
      if (url.pathname === "/callback" || url.pathname === "/callback/") {
        return route.fulfill({ path: FIXTURE, contentType: "text/html" });
      }
      return route.continue();
    }
    if (url.origin !== "https://api.workos.com") return route.abort();
    if (request.method() === "OPTIONS") {
      return route.fulfill({ status: 204, headers: cors });
    }
    if (url.pathname === "/user_management/authorize") {
      seen.authorize = url;
      return ok(route, "text/html", "<p>WorkOS sign-in</p>");
    }
    if (url.pathname === "/user_management/authenticate") {
      seen.authenticate = request.postDataJSON() as Record<string, unknown>;
      return ok(route, "application/json", JSON.stringify(authResponse));
    }
    if (url.pathname === "/user_management/sessions/logout") {
      seen.logout = url;
      return route.fulfill({ status: 204, headers: cors });
    }
    return route.abort();
  });
  return seen;
}

test("sign-in verifies PKCE and callback redirect URI", async ({ page }) => {
  const seen = await mockWorkOS(page);
  await page.goto("/tests/browser/workos.html");
  await expect(page.locator("#signin")).toBeEnabled();
  await page.locator("#signin").click();
  await expect(page).toHaveURL(/api\.workos\.com\/user_management\/authorize/);
  const url = seen.authorize as URL;
  const params = url.searchParams;
  expect(url.origin).toBe("https://api.workos.com");
  expect(url.pathname).toBe("/user_management/authorize");
  expect(params.get("client_id")).toBe(CLIENT_ID);
  expect(params.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
  expect(params.get("response_type")).toBe("code");
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

test("callback signs in and out with mocked WorkOS", async ({ page }) => {
  const seen = await mockWorkOS(page);
  await page.addInitScript(
    (verifier) => sessionStorage.setItem("workos:code-verifier", verifier),
    CODE_VERIFIER,
  );
  await page.goto("/callback?code=test-code");
  await expect(page.locator("#state")).toContainText(USER_ID);
  expect(seen.authenticate).toMatchObject({
    client_id: CLIENT_ID,
    grant_type: "authorization_code",
    code: "test-code",
    code_verifier: CODE_VERIFIER,
  });
  const state = JSON.parse(await page.locator("#state").innerText());
  expect(state.sessionId).toBe(SESSION_ID);
  expect(state.user).toEqual({
    id: USER_ID,
    fullName: "Ada Lovelace",
    email: "ada@example.com",
    imageUrl: IMAGE,
  });
  await page.locator("#get-token").click();
  await expect(page.locator("#token")).toHaveText(JSON.stringify(TOKEN));
  await expect(page.locator("#signout")).toBeEnabled();
  await page.locator("#signout").click();
  await expect(page.locator("#state")).toHaveText(
    /"sessionId":null.*"user":null|"user":null.*"sessionId":null/,
  );
  await expect.poll(() => Boolean(seen.logout)).toBe(true);
  const logout = seen.logout as URL;
  expect(logout.searchParams.get("session_id")).toBe(SESSION_ID);
  await page.locator("#get-token").click();
  await expect(page.locator("#token")).toHaveText("null");
});

test("sign-in preserves only the MCP consent request across the callback", async ({
  page,
}) => {
  await mockWorkOS(page);
  await page.goto("/tests/browser/workos.html");
  await expect(page.locator("#signin")).toBeEnabled();
  await page.evaluate(() =>
    history.replaceState(
      null,
      "",
      "/connect?request=mcp_req_ABC-123&next=https://example.org",
    ),
  );
  await page.locator("#signin").click();
  await expect(page).toHaveURL(/api\.workos\.com\/user_management\/authorize/);
  await page.goto("/callback?code=test-code");
  await expect(page.locator("#state")).toContainText(USER_ID);
  await expect(page).toHaveURL(`${ORIGIN}/connect?request=mcp_req_ABC-123`);
});

test("callback restores an invitation and ignores external state", async ({
  page,
}) => {
  await mockWorkOS(page);
  await page.addInitScript(() => {
    sessionStorage.setItem("workos:code-verifier", "test-verifier");
    sessionStorage.setItem("expensemate:pending-invite", "/invite/example");
  });
  const state = encodeURIComponent(
    JSON.stringify({ returnTo: "https://example.org" }),
  );
  await page.goto(`/callback/?code=test-code&state=${state}`);
  await expect(page.locator("#state")).toContainText(USER_ID);
  await expect(page).toHaveURL(`${ORIGIN}/invite/example`);
});

test("cancelled sign-in leaves a usable signed-out page", async ({ page }) => {
  await mockWorkOS(page);
  await page.goto("/callback?error=access_denied");
  await expect(page.locator("#signin")).toBeEnabled();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect(page.locator("#state")).toContainText('"user":null');
});
