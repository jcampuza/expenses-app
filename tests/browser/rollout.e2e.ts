import { expect, test } from "@playwright/test";

test("token rotation updates the cache without restarting authentication", async ({
  page,
}) => {
  await page.route("**/api/auth?action=*", (route) =>
    route.fulfill({
      json: {
        sessionId: "same",
        user: { id: "user_a", email: "test@example.com" },
        accessToken: new URL(route.request().url()).searchParams.get("action"),
      },
    }),
  );
  await page.goto("/tests/browser/workos.html");
  const result = await page.evaluate(async () => {
    const path = "/src/lib/server-session.ts";
    const { createServerSession } = await import(path);
    let updates = 0;
    const client = await createServerSession(() => updates++);
    const before = await client.getToken(false);
    const rotated = await client.getToken(true);
    const cached = await client.getToken(false);
    client.dispose();
    return { before, rotated, cached, updates };
  });
  expect(result).toEqual({
    before: "session",
    rotated: "refresh",
    cached: "refresh",
    updates: 1,
  });
});

test("only a pilot restore needs confirmation and switching mode unmounts the ledger", async ({
  page,
}) => {
  await page.route("**/shared/workos-preview.ts", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `export const rehearsalUrl = "https://fixture.invalid";
        export const dualClientId = () => "client_test";
        export const workosPreviewClientId = () => null;`,
    }),
  );
  await page.route("**/src/lib/rollout.ts", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `export * from "/src/lib/rollout.ts?original";
      export function subscribeRollout(url, update) {
        window.policy = update;
        update({mode:location.search ? "pilot" : "workos", frozen:true});
        return () => { delete window.policy; };
      }`,
    }),
  );
  await page.route("**/api/auth?action=session", (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["x-expensemate"]).toBe("1");
    return route.fulfill({
      json: {
        sessionId: "restored",
        user: { email: "test@example.com" },
        accessToken: "short-lived",
      },
    });
  });
  await page.goto("/tests/browser/rollout.html?auth=workos");
  const ledger = page.getByText("Ledger mounted");
  await expect(page.getByText(/Continue as test@example.com/)).toBeVisible();
  await expect(ledger).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(ledger).toBeVisible();
  await expect(page.getByText(/Read-only during maintenance/)).toBeVisible();
  await page.evaluate(() =>
    Reflect.get(window, "policy")({ mode: "clerk", frozen: true }),
  );
  await expect(page.getByText(/Sign-in options changed/)).toBeVisible();
  await expect(ledger).toHaveCount(0);
  expect(await page.evaluate(() => "policy" in window)).toBe(false);
  await page.goto("/tests/browser/rollout.html");
  await expect(ledger).toBeVisible();
  await expect(page.getByText(/Continue as/)).toHaveCount(0);
});
