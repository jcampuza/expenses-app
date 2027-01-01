import { expect, test } from "@playwright/test";

test("a restored account needs confirmation and switching mode unmounts the ledger", async ({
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
        update({mode:"pilot", frozen:true});
        return () => { delete window.policy; };
      }`,
    }),
  );
  await page.route("**/src/lib/workos.ts", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `export function createWorkOSClient(id, onState) {
      onState({sessionId:"restored",user:{email:"test@example.com"}});
      return {dispose(){}};
    }`,
    }),
  );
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
});
