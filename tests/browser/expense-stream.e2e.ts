import { expect, test, type Page } from "@playwright/test";
import { expensePageSize } from "../../shared/expenseSearch";

const active = (page: Page) => page.evaluate("window.__searchSubscriptions");
const requests = (page: Page) => page.evaluate("window.__searchRequests");
const scrollToEnd = (page: Page) =>
  page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

test("a failed append retains the list and waits for a manual retry", async ({
  page,
}) => {
  await page.goto("/tests/browser/index.html?paged&failAppend");
  const cards = page.getByRole("button", { name: /Expense \d/ });
  await expect(cards).toHaveCount(expensePageSize);
  await scrollToEnd(page);
  const retry = page.getByRole("button", { name: "Retry loading more" });
  await expect(retry).toBeVisible();
  await expect(cards).toHaveCount(expensePageSize);
  await expect.poll(() => active(page)).toBe(1);
  await retry.click();
  await expect(cards).toHaveCount(expensePageSize * 2);
  await expect.poll(() => active(page)).toBe(1);
  expect(await requests(page)).toBe(3);
});

test("rapid scrolling shares one request and changing filters retires it", async ({
  page,
}) => {
  await page.goto("/tests/browser/index.html?paged");
  await expect(
    page.getByText(`${expensePageSize} expenses loaded`),
  ).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await scrollToEnd(page);
  await expect.poll(() => active(page)).toBe(2);
  await page.evaluate(() => window.scrollTo(0, 0));
  await scrollToEnd(page);
  await expect(page.getByText("Loading more expenses...")).toBeVisible();
  expect(await requests(page)).toBe(2);
  await page.getByRole("button", { name: "You paid", exact: true }).click();
  await expect.poll(() => requests(page)).toBe(3);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(
    page.getByText(`${Math.ceil(expensePageSize / 2)} expenses`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Expense \d/ })).toHaveCount(
    Math.ceil(expensePageSize / 2),
  );
  await expect.poll(() => active(page)).toBe(1);
});
