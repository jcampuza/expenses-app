import { expect, test, type Page } from "@playwright/test";

import { expensePageSize as PAGE_SIZE } from "../../shared/expenseSearch";

const FIRST_PAGE = { paginationOpts: { numItems: PAGE_SIZE, cursor: null } };
const SECOND_PAGE_CURSOR = String(PAGE_SIZE);
const card = (page: Page, n: number) =>
  page.getByRole("button", {
    name: new RegExp(`Expense ${String(n).padStart(2, "0")}`),
  });
const button = (page: Page, name: RegExp) => page.getByRole("button", { name });
const balance = (page: Page) => page.getByText(/Other owes \$5\.00/);
const status = (page: Page) => page.locator("p[role='status']");
const loadMore = (page: Page) =>
  page.getByRole("button", { name: "Load more expenses", exact: true });
const trigger = (page: Page) => page.locator('div[aria-hidden="true"].h-px');
const lastSearch = (page: Page) =>
  page.evaluate("window.__fixtureSearchArgs") as Promise<unknown>;
const expectSearch = async (page: Page, expected: Record<string, unknown>) =>
  expect(await lastSearch(page)).toMatchObject(expected);
const nextFrames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setTimeout(resolve, 50);
          });
        });
      }),
  );
const scrollPageIntoView = (page: Page, n: number) =>
  card(page, n).scrollIntoViewIfNeeded();
const pauseForDebounce = async (page: Page) => {
  // Installing the clock alone still lets time advance during assertions.
  const time = new Date("2027-01-01T12:00:00Z");
  await page.clock.install({ time });
  await page.clock.pauseAt(new Date(time.getTime() + 60_000));
};

test.beforeEach(async ({ page }) => {
  await page.goto("/tests/browser/index.html?paged");
  await expect(card(page, 1)).toBeVisible();
});

test("scrolling appends the next page and keeps cards when scrolling back", async ({
  page,
}) => {
  await expect(card(page, PAGE_SIZE)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await expect(loadMore(page)).toBeVisible();
  await expect(trigger(page)).toHaveCount(1);

  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toBeVisible();
  await expect(status(page)).toHaveText(
    `${PAGE_SIZE * 2} expenses · End of list`,
  );
  await expect(loadMore(page)).toHaveCount(0);
  await expect(trigger(page)).toHaveCount(0);
  await expectSearch(page, {
    paginationOpts: { numItems: PAGE_SIZE, cursor: SECOND_PAGE_CURSOR },
  });

  await scrollPageIntoView(page, 1);
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(1);
  await expect(card(page, PAGE_SIZE * 2)).toHaveCount(1);
  await expect(status(page)).toHaveText(
    `${PAGE_SIZE * 2} expenses · End of list`,
  );
});

test("prefetches before the trigger reaches the viewport", async ({ page }) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await expect(card(page, 1)).toBeVisible();
  const marker = trigger(page);
  await expect(marker).toHaveCount(1);
  const initialDistance = await marker.evaluate(
    (element) => element.getBoundingClientRect().top - window.innerHeight,
  );
  expect(initialDistance).toBeGreaterThan(0);
  await nextFrames(page);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);

  const prefetchDistance = await page.evaluate(() => {
    const element = document.querySelector('div[aria-hidden="true"].h-px');
    if (!(element instanceof HTMLElement)) {
      throw new Error("Missing scroll trigger");
    }
    const top = element.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top - window.innerHeight - 160));
    return element.getBoundingClientRect().top - window.innerHeight;
  });
  expect(prefetchDistance).toBeGreaterThan(0);
  expect(prefetchDistance).toBeLessThanOrEqual(600);

  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toBeVisible();
  await expect(status(page)).toHaveText(`${PAGE_SIZE * 2} expenses loaded`);
  await expect(loadMore(page)).toBeEnabled();
});

test("Load more expenses falls back when IntersectionObserver is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "IntersectionObserver", {
      configurable: true,
      value: undefined,
      writable: true,
    });
  });
  await page.goto("/tests/browser/index.html?paged");
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await expect(loadMore(page)).toBeEnabled();

  await scrollPageIntoView(page, PAGE_SIZE);
  await nextFrames(page);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);

  await loadMore(page).click();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toBeVisible();
  await expect(status(page)).toHaveText(
    `${PAGE_SIZE * 2} expenses · End of list`,
  );
  await expect(loadMore(page)).toHaveCount(0);
  await expectSearch(page, {
    paginationOpts: { numItems: PAGE_SIZE, cursor: SECOND_PAGE_CURSOR },
  });
});

test("loading more shows a pending state and hides the scroll trigger", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(status(page)).toHaveText("Loading more expenses...");
  await expect(loadMore(page)).toBeDisabled();
  await expect(trigger(page)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, {
    paginationOpts: { numItems: PAGE_SIZE, cursor: SECOND_PAGE_CURSOR },
  });

  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(status(page)).toHaveText(`${PAGE_SIZE * 2} expenses loaded`);
  await expect(loadMore(page)).toBeEnabled();
  await expect(trigger(page)).toHaveCount(1);
});

test("search and payer filters reset appended pages", async ({ page }) => {
  const search = page.getByLabel("Search expenses");
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(status(page)).toHaveText(
    `${PAGE_SIZE * 2} expenses · End of list`,
  );

  await search.fill("Expense 02");
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText("1 expense · End of list");
  await expect(loadMore(page)).toHaveCount(0);
  await expectSearch(page, {
    ...FIRST_PAGE,
    search: "Expense 02",
    payer: "all",
  });

  await search.fill("");
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();

  await button(page, /^You paid$/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText("13 expenses · End of list");
  await expect(loadMore(page)).toHaveCount(0);
  await expectSearch(page, { ...FIRST_PAGE, payer: "mine" });

  await button(page, /^They paid$/i).click();
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await expect(loadMore(page)).toBeEnabled();
  await expectSearch(page, { ...FIRST_PAGE, payer: "theirs" });

  await button(page, /^All$/).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, { ...FIRST_PAGE, payer: "all" });
});

test("pending search disables Load more until the debounce applies", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(loadMore(page)).toBeEnabled();
  await expect(status(page)).toHaveText(`${PAGE_SIZE * 2} expenses loaded`);
  await scrollPageIntoView(page, 1);
  await pauseForDebounce(page);
  const search = page.getByLabel("Search expenses");
  await search.fill("Expense");
  await expect(loadMore(page)).toBeDisabled();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(status(page)).toHaveText("Loading expenses...");
  await page.clock.fastForward(350);
  await page.clock.resume();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expectSearch(page, {
    ...FIRST_PAGE,
    search: "Expense",
  });
  await expect(loadMore(page)).toBeEnabled();
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
});

test("pending You paid filter disables Load more until results land", async ({
  page,
}) => {
  await expect(loadMore(page)).toBeEnabled();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await button(page, /^You paid$/i).click();
  await expectSearch(page, { ...FIRST_PAGE, payer: "mine" });
  await expect(loadMore(page)).toBeDisabled();
  await expect(card(page, 2)).toBeVisible();
  await expect(status(page)).toHaveText("Loading expenses...");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, 2)).toHaveCount(0);
  await expect(status(page)).toHaveText("13 expenses · End of list");
  await expect(loadMore(page)).toHaveCount(0);
});

test("pending They paid filter re-enables Load more after results land", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE * 3}`);
  await expect(card(page, 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await button(page, /^They paid$/i).click();
  await expectSearch(page, { ...FIRST_PAGE, payer: "theirs" });
  await expect(loadMore(page)).toBeDisabled();
  await expect(card(page, 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 2)).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(loadMore(page)).toBeEnabled();
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
});

test("stale cards are blocked while the filter is pending", async ({
  page,
}) => {
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:hold-search")),
  );
  await pauseForDebounce(page);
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

test("indexing shows progress without paging controls and recovers", async ({
  page,
}) => {
  await page.goto("/tests/browser/index.html?paged&indexing=1");
  await expect(
    page.getByRole("status").filter({ hasText: /Indexing expenses/i }),
  ).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(loadMore(page)).toHaveCount(0);
  await expect(trigger(page)).toHaveCount(0);

  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await expect(card(page, 1)).toBeVisible();
  await expect(loadMore(page)).toBeEnabled();
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
});

test("search errors retry from the first page with Retry loading expenses", async ({
  page,
}) => {
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:fail-search")),
  );
  await expect(page.getByRole("alert")).toContainText(
    /Couldn't load expenses/i,
  );
  await expect(button(page, /^Retry loading expenses$/i)).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:resolve-search")),
  );
  await button(page, /^Retry loading expenses$/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(loadMore(page)).toBeEnabled();
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await expectSearch(page, FIRST_PAGE);
});

test("a draft survives a remote insertion and refreshed pages", async ({
  page,
}) => {
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await card(page, PAGE_SIZE + 1).click();
  const dialog = page.getByRole("dialog", { name: "Edit Expense" });
  const name = dialog.getByLabel("Name", { exact: true });
  await name.fill("Unsaved changes");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:remote-insert")),
  );
  await expect(dialog).toBeVisible();
  await expect(name).toHaveValue("Unsaved changes");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("button", { name: /Remote purchase/ }),
  ).toBeVisible();
  // The marker may still be near the viewport and append a fresh second page.
  await expect(card(page, PAGE_SIZE * 2)).toHaveCount(0);
  await expect(card(page, 1)).toHaveCount(1);
});

test("another participant changing the ledger drops appended pages and restarts from the live first page", async ({
  page,
}) => {
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toBeVisible();
  await scrollPageIntoView(page, 1);
  await page.evaluate(() =>
    window.dispatchEvent(new Event("fixture:remote-insert")),
  );
  await expect(
    page.getByRole("button", { name: /Remote purchase/ }),
  ).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses loaded`);
  await scrollPageIntoView(page, PAGE_SIZE - 1);
  await expect(card(page, PAGE_SIZE)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE * 2)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE * 2} expenses loaded`);
});

test("deleting from an appended page returns to End of list and restores focus", async ({
  page,
}) => {
  await page.goto(`/tests/browser/index.html?paged=${PAGE_SIZE + 1}`);
  await expect(card(page, 1)).toBeVisible();
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(status(page)).toHaveText(
    `${PAGE_SIZE + 1} expenses · End of list`,
  );
  await expect(loadMore(page)).toHaveCount(0);
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await card(page, PAGE_SIZE + 1).click();
  const dialog = page.getByRole("dialog", { name: "Edit Expense" });
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(card(page, 1)).toHaveCount(1);
  await expect(card(page, PAGE_SIZE)).toHaveCount(1);
  await expect(page.getByLabel("Search expenses")).toBeFocused();
  await expect(loadMore(page)).toHaveCount(0);
  await expect(status(page)).toHaveText(`${PAGE_SIZE} expenses · End of list`);
});

test("empty results keep balance unchanged", async ({ page }) => {
  await expect(balance(page)).toBeVisible();
  await scrollPageIntoView(page, PAGE_SIZE);
  await expect(card(page, PAGE_SIZE + 1)).toBeVisible();
  await expect(balance(page)).toBeVisible();
  const search = page.getByLabel("Search expenses");
  await search.fill("zxqnomatches");
  await expect(
    page.getByRole("status").filter({ hasText: /No expenses/i }),
  ).toBeVisible();
  await expect(card(page, 1)).toHaveCount(0);
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(loadMore(page)).toHaveCount(0);
  await expect(balance(page)).toBeVisible();
  await expectSearch(page, { ...FIRST_PAGE, search: "zxqnomatches" });
  await search.fill("");
  await expect(card(page, 1)).toBeVisible();
  await expect(card(page, PAGE_SIZE + 1)).toHaveCount(0);
  await expect(balance(page)).toBeVisible();
  await button(page, /^You paid$/i).click();
  await expect(card(page, 1)).toBeVisible();
  await expect(balance(page)).toBeVisible();
});
