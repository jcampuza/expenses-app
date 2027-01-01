import { expect, test, type Page } from "@playwright/test";

import { expensePageSize as PAGE_SIZE } from "../../shared/expenseSearch";
const FIRST_PAGE = { paginationOpts: { numItems: PAGE_SIZE, cursor: null } };
const card = (page: Page, n: number) =>
  page.getByRole("button", {
    name: new RegExp(`Expense ${String(n).padStart(2, "0")}`),
  });
const button = (page: Page, name: RegExp) => page.getByRole("button", { name });
const balance = (page: Page) => page.getByText(/Other owes \$5\.00/);
const lastSearch = (page: Page) =>
  page.evaluate("window.__fixtureSearchArgs") as Promise<unknown>;
const expectSearch = async (page: Page, expected: Record<string, unknown>) =>
  expect(await lastSearch(page)).toMatchObject(expected);

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/index.html?paged");
  await expect(card(page, 1)).toBeVisible();
});

test("next and previous move between server pages", async ({ page }) => {
  await expect(card(page, PAGE_SIZE)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expectSearch(page, {
    paginationOpts: { numItems: PAGE_SIZE, cursor: expect.any(String) },
  });
  await button(page, /Previous/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, FIRST_PAGE);
});

test("search and payer reset paging", async ({ page }) => {
  const search = page.getByLabel("Search expenses");
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await search.fill("Expense 02");
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, {
    ...FIRST_PAGE,
    search: "Expense 02",
    payer: "all",
  });
  await search.fill("");
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await button(page, /You paid/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, { ...FIRST_PAGE, payer: "mine" });
  await button(page, /They paid/i).click();
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await button(page, /^All$/).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toBeVisible();
});

test("empty results keep balance unchanged", async ({ page }) => {
  await expect(balance(page)).toBeVisible();
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(balance(page)).toBeVisible();
  const search = page.getByLabel("Search expenses");
  await search.fill("zxqnomatches");
  await expect(
    page.getByRole("status").filter({ hasText: /No expenses/i }),
  ).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(balance(page)).toBeVisible();
  await expectSearch(page, { ...FIRST_PAGE, search: "zxqnomatches" });
  await search.fill("");
  await button(page, /You paid/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(balance(page)).toBeVisible();
});
