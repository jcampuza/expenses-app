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
