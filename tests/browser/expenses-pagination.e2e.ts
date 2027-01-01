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

test("pending search disables Next until the debounce applies", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(button(page, /Next/i)).toBeEnabled();
  await page.clock.install();
  const search = page.getByLabel("Search expenses");
  await search.fill("Expense");
  await expect(button(page, /Next/i)).toBeDisabled();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await page.clock.fastForward(350);
  await page.clock.resume();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, {
    ...FIRST_PAGE,
    search: "Expense",
  });
  await expect(button(page, /Next/i)).toBeEnabled();
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
});

test("pending filter query disables Next until results land", async ({
  page,
}) => {
  await expect(button(page, /Next/i)).toBeEnabled();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await button(page, /^You paid$/i).click();
  await expectSearch(page, { ...FIRST_PAGE, payer: "mine" });
  await expect(button(page, /Next/i)).toBeDisabled();
  await expect(card(page, 2)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toHaveCount(0);
  await expect(button(page, /Next/i)).toBeDisabled();
});

test("pending They paid filter re-enables Next after results land", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await expect(card(page, 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await button(page, /^They paid$/i).click();
  await expectSearch(page, { ...FIRST_PAGE, payer: "theirs" });
  await expect(button(page, /Next/i)).toBeDisabled();
  await expect(card(page, 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(button(page, /Next/i)).toBeEnabled();
});

test("stale cards are blocked while the filter is pending", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await page.clock.install();
  const stale = card(page, 1);
  await page.getByLabel("Search expenses").fill("Expense 02");
  await expect(stale).toBeVisible();
  await stale.click({ force: true });
  await expect(page.getByRole("dialog", { name: "Edit Expense" })).toHaveCount(
    0,
  );
  await page.clock.fastForward(350);
  await page.clock.resume();
  await expectSearch(page, { ...FIRST_PAGE, search: "Expense 02" });
  await expect(stale).toBeVisible();
  await stale.click({ force: true });
  await expect(page.getByRole("dialog", { name: "Edit Expense" })).toHaveCount(
    0,
  );
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 2)).toBeVisible();
  await expect(stale).toHaveCount(0);
  await card(page, 2).click();
  await expect(
    page.getByRole("dialog", { name: "Edit Expense" }),
  ).toBeVisible();
});

test("editing inside the active payer filter removes the row and updates the balance", async ({
  page,
}) => {
  await page.goto("/tests/browser/index.html");
  await button(page, /^You paid$/i).click();
  const coffee = page.getByRole("button", { name: /Coffee/ });
  await expect(coffee).toBeVisible();
  await expect(balance(page)).toBeVisible();
  await coffee.click();
  const dialog = page.getByRole("dialog", { name: "Edit Expense" });
  await dialog.getByLabel("Who Paid?").selectOption({ label: "Them" });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(coffee).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: /No expenses/i }),
  ).toBeVisible();
  await expect(page.getByText(/You owe \$5\.00/)).toBeVisible();
  await expectSearch(page, { ...FIRST_PAGE, payer: "mine" });
});

test("indexing shows progress and disables paging", async ({ page }) => {
  await page.goto("/tests/browser/index.html?paged&indexing=1");
  await expect(
    page.getByRole("status").filter({ hasText: /Indexing expenses/i }),
  ).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(button(page, /Next/i)).toBeDisabled();
  await expect(button(page, /Previous/i)).toBeDisabled();
});

test("search errors can retry from the first page", async ({ page }) => {
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:fail-search")),
  );
  await expect(page.getByRole("alert")).toContainText(
    /Couldn't load expenses/i,
  );
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await button(page, /Retry from first page/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(button(page, /Next/i)).toBeEnabled();
  await expectSearch(page, FIRST_PAGE);
});

test("a draft survives a remote insertion while on page two", async ({
  page,
}) => {
  await button(page, /Next/i).click();
  await card(page, PAGE_SIZE + 1).click();
  const dialog = page.getByRole("dialog", { name: "Edit Expense" });
  const name = dialog.getByLabel("Name", { exact: true });
  await name.fill("Unsaved changes");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:remote-insert")),
  );
  await expect.poll(() => lastSearch(page)).toMatchObject(FIRST_PAGE);
  await expect(name).toHaveValue("Unsaved changes");
});

test("another participant changing the ledger invalidates old page boundaries", async ({
  page,
}) => {
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:remote-insert")),
  );
  await expect(button(page, /Remote purchase/i)).toBeVisible();
  await expectSearch(page, FIRST_PAGE);
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE)).toBeVisible();
});

test("deleting on a later page restarts pagination and restores focus", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE + 1}`);
  await expect(card(page, 1)).toBeVisible();
  await button(page, /Next/i).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(button(page, /Previous/i)).toBeEnabled();
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await card(page, PAGE_SIZE + 1).click();
  const dialog = page.getByRole("dialog", { name: "Edit Expense" });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(card(page, 1)).toBeVisible();
  await expect(page.getByLabel("Search expenses")).toBeFocused();
  await expect(button(page, /Previous/i)).toBeDisabled();
  await expect(card(page, PAGE_SIZE)).toBeVisible();
  await expectSearch(page, FIRST_PAGE);
  await expect(button(page, /Next/i)).toBeDisabled();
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
