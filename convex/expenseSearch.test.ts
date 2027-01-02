/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const makeTest = () => convexTest(schema, modules);
type T = ReturnType<typeof makeTest>;
type Client = ReturnType<T["withIdentity"]>;
type Reader = Pick<Client, "query">;
type Payer = "all" | "mine" | "theirs";
type Cid = Id<"user_connections">;
type Uid = Id<"users">;
type Item = FunctionReturnType<typeof oldQ>["items"][number];
const sumQ = api.expenses.getSharedSummary;
const oldQ = api.expenses.getSharedExpenses;
const searchQ = api.expenses.searchSharedExpenses;
const addQ = api.expenses.addExpense;
const updateQ = api.expenses.updateExpense;
const deleteQ = api.expenses.deleteExpense;
const invite = api.invitations.getInvitationLink;
const connected = api.connections.getConnectedUsers;

const clientFor = (t: T, subject: string, name = subject) =>
  t.withIdentity({ subject, issuer: subject, tokenIdentifier: subject, name });

async function createUser(t: T, subject: string, name: string) {
  const client = clientFor(t, subject, name);
  const { userId, status } = await client.mutation(api.user.persist, {});
  expect(status).toBe("created");
  return { client, userId, name };
}

async function connect(a: Client, b: Client, bId: Uid) {
  const { invitationLink } = await a.mutation(invite, {});
  await b.mutation(api.invitations.acceptInvitation, {
    token: invitationLink.split("/").pop()!,
  });
  const found = (await a.query(connected, {})).find((c) => c.userId === bId);
  if (!found) throw new Error("Connection was not created");
  return found.connectionId;
}

async function makePair(t: T) {
  const alice = await createUser(t, "user_alice", "Alice");
  const bob = await createUser(t, "user_bob", "Bob");
  const id = await connect(alice.client, bob.client, bob.userId);
  return { alice, bob, a: alice.userId, b: bob.userId, id };
}

const base = {
  name: "Dinner",
  date: "2026-01-01",
  category: "Food",
  totalCost: 100,
  currency: "USD",
  splitEqually: true,
};
const add = (c: Client, id: Cid, by: Uid, extra: Partial<typeof base> = {}) =>
  c.mutation(addQ, { ...base, connectionId: id, paidBy: by, ...extra });

type Spec = [string, string, string, number, "alice" | "bob"];
const sample: Spec[] = [
  ["Dinner at Luigi", "Food", "2026-01-05", 100, "alice"],
  ["Taxi ride", "Transportation", "2026-01-04", 40, "bob"],
  ["Weekly groceries", "Groceries", "2026-01-03", 60, "alice"],
  ["Coffee beans", "Food", "2026-01-02", 20, "bob"],
];
async function seed(t: T, specs = sample) {
  const p = await makePair(t);
  for (const [name, category, date, totalCost, payer] of specs) {
    const c = payer === "alice" ? p.alice.client : p.bob.client;
    await add(c, p.id, payer === "alice" ? p.a : p.b, {
      name,
      category,
      date,
      totalCost,
    });
  }
  return p;
}

const sum = (c: Reader, id: Cid) => c.query(sumQ, { connectionId: id });
test("concurrent retries create one ledger entry and cannot resurrect deleted expenses", async () => {
  const t = makeTest();
  const { alice, bob, a, id } = await makePair(t);
  const args = { ...base, connectionId: id, paidBy: a, requestId: "submit-1" };
  const submit = () => alice.client.mutation(addQ, args);
  const [one, two] = await Promise.all([submit(), submit()]);
  expect(one).toEqual(two);
  expect(await sum(alice.client, id)).toMatchObject({
    ledgerVersion: 1,
    totalBalance: 50,
  });
  await expect(
    alice.client.mutation(addQ, { ...args, totalCost: 200 }),
  ).rejects.toThrow(/already used/);
  const another = { ...args, name: " dinner ", date: "2026-01-01T21:00:00Z" };
  await expect(bob.client.mutation(addQ, another)).rejects.toThrow(
    /already exists/,
  );
  const allowed = await bob.client.mutation(addQ, {
    ...another,
    allowDuplicate: true,
  });
  expect(allowed._id).not.toBe(one._id);
  await bob.client.mutation(deleteQ, { id: one._id, expectedRevision: 0 });
  await expect(submit()).rejects.toThrow(/deleted/);
  expect(await sum(bob.client, id)).toMatchObject({
    ledgerVersion: 3,
    totalBalance: -50,
  });
  expect(
    await t.mutation(internal.balances.reconcile, {
      connectionId: id,
      dryRun: true,
    }),
  ).toEqual({ status: "verified", count: 1 });
});

test("a competing edit invalidates old edits and deletes without changing the saved balance", async () => {
  const t = makeTest();
  const { alice, bob, a, id } = await makePair(t);
  const expense = await add(alice.client, id, a);
  const args = {
    connectionId: id,
    id: expense._id,
    paidBy: a,
    splitEqually: true,
    expectedRevision: 0,
  };
  const results = await Promise.allSettled([
    alice.client.mutation(updateQ, { ...args, name: "A" }),
    bob.client.mutation(updateQ, { ...args, name: "B" }),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await expect(
    bob.client.mutation(deleteQ, { id: expense._id, expectedRevision: 0 }),
  ).rejects.toThrow(/reopen/);
  await expect(
    alice.client.mutation(updateQ, {
      ...args,
      expectedRevision: undefined,
      totalCost: 777,
    }),
  ).rejects.toThrow(/reopen/);
  expect(await sum(alice.client, id)).toMatchObject({
    ledgerVersion: 2,
    totalBalance: 50,
  });
  const latest = await alice.client.mutation(updateQ, {
    ...args,
    expectedRevision: 1,
    totalCost: 80,
  });
  expect(latest.expense.revision).toBe(2);
  await bob.client.mutation(deleteQ, { id: expense._id, expectedRevision: 2 });
  expect((await sum(alice.client, id)).totalBalance).toBe(0);
});
test("summary and dashboard stay within ten document reads after 100 writes", async () => {
  const t = convexTest({
    schema,
    modules,
    transactionLimits: { documentsRead: 10 },
  });
  const { alice, bob, id, a } = await makePair(t);
  for (let i = 0; i < 100; i++)
    await add(alice.client, id, a, { totalCost: 10.01 });
  expect((await sum(alice.client, id)).totalBalance).toBe(500.5);
  expect((await sum(bob.client, id)).totalBalance).toBe(-500.5);
  expect((await alice.client.query(connected, {}))[0].totalBalance).toBe(500.5);
  await expect(alice.client.query(oldQ, { connectionId: id })).rejects.toThrow(
    /limit|documents/i,
  );
});

test("editing an unindexed import invalidates the saved total until verified", async () => {
  const t = makeTest();
  const { alice, id, a, b } = await makePair(t);
  const expenseId = await t.run(async (ctx) => {
    const expenseId = await ctx.db.insert("expenses", {
      name: "Pending",
      date: "2026-01-01",
      currency: "USD",
      paidBy: a,
      totalCost: 10,
    });
    for (const userId of [a, b])
      await ctx.db.insert("user_expenses", {
        expenseId,
        userId,
        amountPaid: userId === a ? 10 : 0,
        amountOwed: 5,
      });
    return expenseId;
  });
  await alice.client.mutation(updateQ, {
    connectionId: id,
    id: expenseId,
    paidBy: b,
    splitEqually: false,
    totalCost: 11,
  });
  expect((await sum(alice.client, id)).totalBalance).toBe(-11);
  expect(
    (
      await t.mutation(internal.balances.reconcile, {
        connectionId: id,
        dryRun: true,
      })
    ).status,
  ).toBe("missing");
});

test("saved balances follow payer and split edits, deletion, audit and repair", async () => {
  const t = makeTest();
  const { alice, bob, id, a, b } = await makePair(t);
  const audit = (dryRun = true) =>
    t.mutation(internal.balances.reconcile, { connectionId: id, dryRun });
  const first = await add(alice.client, id, a, { totalCost: 10.01 });
  const second = await add(bob.client, id, b, { totalCost: 5.01 });
  expect(await audit()).toEqual({ status: "verified", count: 2 });
  await bob.client.mutation(updateQ, {
    connectionId: id,
    id: first._id,
    paidBy: b,
    splitEqually: false,
    totalCost: 13,
  });
  expect((await sum(alice.client, id)).totalBalance).toBe(-(13 + 5.01 / 2));
  expect((await sum(bob.client, id)).totalBalance).toBe(13 + 5.01 / 2);
  expect((await audit()).status).toBe("verified");
  await alice.client.mutation(deleteQ, { id: second._id });
  expect(await audit()).toEqual({ status: "verified", count: 1 });
  await t.run((ctx) =>
    ctx.db.patch("user_connections", id, {
      inviterBalance: { count: 1, total: 123, correction: 0 },
    }),
  );
  expect((await audit()).status).toBe("mismatch");
  expect((await audit()).status).toBe("mismatch");
  expect((await audit(false)).status).toBe("rebuilt");
  expect((await sum(alice.client, id)).totalBalance).toBe(-13);
  await bob.client.mutation(deleteQ, { id: first._id, expectedRevision: 1 });
  expect(await audit()).toEqual({ status: "verified", count: 0 });
  expect((await sum(alice.client, id)).totalBalance).toBe(0);
});

test("partial imports never expose a partial balance, even with a live write", async () => {
  const t = convexTest({ schema, modules, transactionLimits: true });
  const { alice, bob, id, a, b } = await makePair(t);
  await t.run((ctx) =>
    ctx.db.patch("user_connections", id, { inviterBalance: undefined }),
  );
  for (let start = 0; start < 569; start += 50)
    await t.run(async (ctx) => {
      for (let i = start; i < Math.min(start + 50, 569); i++) {
        const expenseId = await ctx.db.insert("expenses", {
          name: `Groceries ${i}`,
          date: "2026-01-01",
          paidBy: a,
          totalCost: 10.01,
          currency: "USD",
        });
        for (const userId of [a, b])
          await ctx.db.insert("user_expenses", {
            expenseId,
            userId,
            amountPaid: userId === a ? 10.01 : 0,
            amountOwed: 5.005,
          });
      }
    });
  const audit = (dryRun = true) =>
    t.mutation(internal.balances.reconcile, { connectionId: id, dryRun });
  await expect(audit(false)).rejects.toThrow(/review/);
  for (let i = 0; i < 12; i++) {
    const result = await t.mutation(internal.expenseIndex.backfill, {
      dryRun: false,
    });
    expect(result.more).toBe(i !== 11);
    if (i === 5) await add(bob.client, id, b, { totalCost: 20 });
    if (result.more) {
      await expect(sum(alice.client, id)).rejects.toThrow(/requires review/);
      await expect(old(bob.client, id)).rejects.toThrow(/requires review/);
      expect(
        (await alice.client.query(connected, { allowUnavailable: true }))[0]
          .totalBalance,
      ).toBeNull();
    }
  }
  expect((await sum(alice.client, id)).totalBalance).toBe(569 * 5.005 - 10);
  expect(await audit()).toEqual({ status: "missing", count: 570 });
  expect((await audit(false)).status).toBe("rebuilt");
  expect((await audit()).status).toBe("verified");
  expect((await sum(bob.client, id)).totalBalance).toBe(
    (await old(bob.client, id)).totalBalance,
  );
}, 15000);
const old = (c: Reader, id: Cid) => c.query(oldQ, { connectionId: id });
test("compatibility history reads only the selected pair's indexed records", async () => {
  const t = convexTest({
    schema,
    modules,
    transactionLimits: { documentsRead: 15 },
  });
  const { alice, bob, id, a } = await makePair(t);
  const charlie = await createUser(t, "user_charlie", "Charlie");
  const ac = await connect(alice.client, charlie.client, charlie.userId);
  await add(alice.client, id, a, { name: "Shared" });
  for (let i = 0; i < 20; i++)
    await add(alice.client, ac, a, { name: "Other pair" });
  for (const [client, total] of [
    [alice.client, 50],
    [bob.client, -50],
  ] as const) {
    const ledger = await old(client, id);
    expect(ledger.items.map((row) => row.expense.name)).toEqual(["Shared"]);
    expect(ledger.totalBalance).toBe(total);
    expect(ledger.items[0].balance).toBe(total);
  }
});
const names = (xs: Item[]) => xs.map((x) => x.expense.name);
const byId = (xs: Item[], id: string) => xs.find((x) => x.expense._id === id);
const page = (
  c: Reader,
  id: Cid,
  search = "",
  payer: Payer = "all",
  cursor: string | null = null,
  numItems = 25,
) =>
  c.query(searchQ, {
    connectionId: id,
    search,
    payer,
    paginationOpts: { numItems, cursor },
  });

async function all(
  c: Reader,
  id: Cid,
  search = "",
  payer: Payer = "all",
  numItems = 25,
) {
  const items: Item[] = [];
  let cursor: string | null = null;
  for (let pages = 1; pages <= 20; pages++) {
    const result = await page(c, id, search, payer, cursor, numItems);
    items.push(...result.page);
    if (result.isDone) return { items, pages };
    cursor = result.continueCursor;
  }
  throw new Error("Pagination did not finish");
}

test("summary, payer filters, and text search match legacy items", async () => {
  const t = makeTest();
  const { alice, bob, a, b, id } = await seed(t);
  for (const [c, user, total] of [
    [alice.client, { _id: b, name: "Bob" }, 50],
    [bob.client, { _id: a, name: "Alice" }, -50],
  ] as const) {
    expect(await sum(c, id)).toEqual({
      user,
      totalBalance: total,
      ledgerVersion: 4,
    });
  }
  for (const payer of ["all", "mine", "theirs"] as Payer[]) {
    for (const [user, uid] of [
      [alice, a],
      [bob, b],
    ] as const) {
      const legacy = (await old(user.client, id)).items;
      const want =
        payer === "all"
          ? legacy
          : legacy.filter(
              (x) => (x.expense.paidBy === uid) === (payer === "mine"),
            );
      expect((await all(user.client, id, "", payer)).items).toEqual(want);
    }
  }
  const legacy = (await old(alice.client, id)).items;
  const cases = [
    ["DINNER", "all", ["Dinner at Luigi"]],
    ["Food", "mine", ["Dinner at Luigi"]],
    ["Food", "theirs", ["Coffee beans"]],
    ["grocer", "all", ["Weekly groceries"]],
    ["nonexistent", "all", []],
  ] as const;
  for (const [search, payer, want] of cases) {
    const { items, pages } = await all(alice.client, id, search, payer);
    expect(names(items).sort()).toEqual([...want].sort());
    for (const item of items)
      expect(item).toEqual(byId(legacy, item.expense._id));
    if (!want.length) expect(pages).toBe(1);
  }
});

test("searchSharedExpenses paginates in date order and validates args", async () => {
  const t = makeTest();
  const { alice, bob, a, b, id } = await makePair(t);
  for (let i = 0; i < 30; i++) {
    const day = String(((i * 11) % 30) + 1).padStart(2, "0");
    const alicePaid = i % 2 === 0;
    await add(alicePaid ? alice.client : bob.client, id, alicePaid ? a : b, {
      name: `Expense ${day}`,
      date: `2026-01-${day}T12:00:00.000Z`,
      totalCost: 10 + i * 2,
    });
  }
  const legacy = await old(alice.client, id);
  const dates = (xs: Item[]) => xs.map((x) => Date.parse(x.expense.date));
  expect(dates(legacy.items)).toEqual(
    [...dates(legacy.items)].sort((l, r) => r - l),
  );
  const first = await page(alice.client, id);
  expect(first.page).toEqual(legacy.items.slice(0, 25));
  expect(first.isDone).toBe(false);
  const second = await page(alice.client, id, "", "all", first.continueCursor);
  expect(second.page).toEqual(legacy.items.slice(25));
  expect(second.isDone).toBe(true);
  await expect(page(alice.client, id, "", "all", null, 51)).rejects.toThrow();
  await expect(page(alice.client, id, "z".repeat(101))).rejects.toThrow();
  const max = await page(alice.client, id, "", "all", null, 50);
  expect([max.page.length, max.isDone]).toEqual([30, true]);
  expect((await all(alice.client, id, "q".repeat(100))).items).toEqual([]);
});

test("removing a connection reads only that pair and leaves other histories intact", async () => {
  const t = convexTest({
    schema,
    modules,
    transactionLimits: { documentsRead: 15 },
  });
  const { alice, bob, id, a } = await makePair(t);
  const charlie = await createUser(t, "user_charlie", "Charlie");
  const ac = await connect(alice.client, charlie.client, charlie.userId);
  const expense = await add(alice.client, id, a);
  for (let i = 0; i < 20; i++) await add(alice.client, ac, a);
  await bob.client.mutation(api.connections.deleteConnection, {
    connectionId: id,
  });
  expect(await bob.client.query(connected, {})).toEqual([]);
  expect((await sum(charlie.client, ac)).totalBalance).toBe(-1000);
  await t.run(async (ctx) => {
    expect(await ctx.db.get("expenses", expense._id)).toBeNull();
    expect(
      await ctx.db
        .query("user_expenses")
        .withIndex("by_expense", (q) => q.eq("expenseId", expense._id))
        .first(),
    ).toBeNull();
  });
});

test("connection removal aborts on an extra share outside the pair", async () => {
  const t = makeTest();
  const { alice, id, a } = await makePair(t);
  const charlie = await createUser(t, "user_charlie", "Charlie");
  const expense = await add(alice.client, id, a);
  await t.run((ctx) =>
    ctx.db.insert("user_expenses", {
      expenseId: expense._id,
      userId: charlie.userId,
      amountOwed: 0,
      amountPaid: 0,
    }),
  );
  await expect(
    alice.client.mutation(api.connections.deleteConnection, {
      connectionId: id,
    }),
  ).rejects.toThrow(/two distinct/);
  await t.run(async (ctx) => {
    expect(await ctx.db.get("user_connections", id)).toBeTruthy();
    expect(await ctx.db.get("expenses", expense._id)).toBeTruthy();
    expect(await ctx.db.query("user_expenses").take(4)).toHaveLength(3);
  });
});

test("pending and quarantined expenses only block their own pair", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);
  const charlie = await createUser(t, "user_charlie", "Charlie");
  const ac = await connect(alice.client, charlie.client, charlie.userId);
  await add(alice.client, id, a);
  const broken = await t.run(async (ctx) => {
    const expenseId = await ctx.db.insert("expenses", {
      name: "Legacy",
      date: "bad date",
      currency: "USD",
      totalCost: 10,
      paidBy: a,
    });
    for (const userId of [a, charlie.userId])
      await ctx.db.insert("user_expenses", {
        expenseId,
        userId,
        amountPaid: userId === a ? 10 : 0,
        amountOwed: 5,
      });
    return expenseId;
  });
  expect((await page(alice.client, ac)).indexing).toBe(true);
  await expect(
    alice.client.mutation(api.connections.deleteConnection, {
      connectionId: ac,
    }),
  ).rejects.toThrow(/requires review/);
  expect((await page(alice.client, id)).page).toHaveLength(1);
  const result = await t.mutation(internal.expenseIndex.backfill, {
    dryRun: false,
  });
  expect(result.invalid).toEqual([broken]);
  await expect(old(alice.client, ac)).rejects.toThrow(/requires review/);
  await expect(sum(alice.client, ac)).rejects.toThrow(/requires review/);
  await expect(page(alice.client, ac)).rejects.toThrow(/requires review/);
  expect((await page(alice.client, id)).page).toHaveLength(1);
  expect((await sum(alice.client, id)).totalBalance).toBe(50);
  const dashboard = await alice.client.query(connected, {
    allowUnavailable: true,
  });
  expect(dashboard.find((row) => row.connectionId === id)?.totalBalance).toBe(
    50,
  );
  expect(
    dashboard.find((row) => row.connectionId === ac)?.totalBalance,
  ).toBeNull();
  await expect(alice.client.query(connected, {})).rejects.toThrow(
    /requires review/,
  );
  await t.run((ctx) => ctx.db.delete("expenses", broken));
  await expect(sum(alice.client, ac)).rejects.toThrow(/requires review/);
  await expect(sum(charlie.client, ac)).rejects.toThrow(/requires review/);
  expect((await sum(alice.client, id)).totalBalance).toBe(50);
});

test("quarantine clears all stale links, including fourth and later participants", async () => {
  const t = makeTest();
  const { alice, a, b } = await makePair(t);
  const c = await createUser(t, "user_c", "C");
  const d = await createUser(t, "user_d", "D");
  const ad = await connect(alice.client, d.client, d.userId);
  const broken = await t.run(async (ctx) => {
    const expenseId = await ctx.db.insert("expenses", {
      name: "Import",
      date: "2026-01-01",
      paidBy: a,
      totalCost: 10,
      currency: "USD",
    });
    for (const userId of [a, b, c.userId, d.userId])
      await ctx.db.insert("user_expenses", {
        expenseId,
        userId,
        otherUserId: userId === d.userId ? a : undefined,
        amountPaid: 0,
        amountOwed: 5,
      });
    return expenseId;
  });
  expect(
    (await t.mutation(internal.expenseIndex.backfill, { dryRun: false }))
      .invalid,
  ).toEqual([broken]);
  const rows = await t.run((ctx) =>
    ctx.db
      .query("user_expenses")
      .withIndex("by_expense", (q) => q.eq("expenseId", broken))
      .take(5),
  );
  expect(rows).toHaveLength(4);
  expect(rows.every((row) => row.otherUserId === undefined)).toBe(true);
  for (const reader of [alice.client, d.client]) {
    await expect(sum(reader, ad)).rejects.toThrow(/requires review/);
    await expect(page(reader, ad)).rejects.toThrow(/requires review/);
  }
});

test("one-sided and orphaned share imports cannot silently change totals", async () => {
  const t = makeTest();
  const { alice, bob, a, id } = await makePair(t);
  const expense = await add(alice.client, id, a);
  const row = (await old(alice.client, id)).items[0].userAExpense;
  await t.run((ctx) =>
    ctx.db.patch("user_expenses", row._id, { otherUserId: undefined }),
  );
  for (const reader of [alice.client, bob.client])
    await expect(sum(reader, id)).rejects.toThrow(/requires review/);
  await t.mutation(internal.expenseIndex.backfill, {
    dryRun: false,
    retryId: expense._id,
  });
  expect((await sum(alice.client, id)).totalBalance).toBe(50);
  await t.run((ctx) => ctx.db.delete("expenses", expense._id));
  for (const reader of [alice.client, bob.client]) {
    await expect(sum(reader, id)).rejects.toThrow(/requires review/);
    await expect(old(reader, id)).rejects.toThrow(/requires review/);
  }
});

test("ledger version invalidates navigation on another participant's writes", async () => {
  const t = makeTest();
  const { alice, bob, b, id } = await makePair(t);
  const version = async () => (await sum(alice.client, id)).ledgerVersion;
  expect(await version()).toBe(0);
  const row = await add(bob.client, id, b, { name: "किताब" });
  expect((await page(alice.client, id, "किताब")).page).toHaveLength(1);
  expect(await version()).toBe(1);
  await bob.client.mutation(updateQ, {
    connectionId: id,
    id: row._id,
    paidBy: b,
    splitEqually: true,
    name: "שָׁלוֹם",
  });
  expect(await version()).toBe(2);
  expect((await page(alice.client, id, "שָׁלוֹם")).page).toHaveLength(1);
  await bob.client.mutation(deleteQ, { id: row._id, expectedRevision: 1 });
  expect(await version()).toBe(3);
});

test("orders mixed-offset and date-only expenses by instant", async () => {
  const t = makeTest();
  const { alice, bob, a, b, id } = await makePair(t);
  const specs = [
    ["Date only", "2026-01-02", "bob"],
    ["UTC noon", "2026-01-02T12:00:00Z", "alice"],
    ["Plus nine", "2026-01-02T08:00:00+09:00", "alice"],
    ["Minus five", "2026-01-01T22:00:00-05:00", "bob"],
  ] as const;
  for (const [name, date, paid] of specs) {
    await add(
      paid === "alice" ? alice.client : bob.client,
      id,
      paid === "alice" ? a : b,
      {
        name,
        date,
      },
    );
  }
  const cases = [
    ["all", ["UTC noon", "Minus five", "Date only", "Plus nine"]],
    ["mine", ["UTC noon", "Plus nine"]],
    ["theirs", ["Minus five", "Date only"]],
  ] as const;
  for (const [payer, want] of cases) {
    expect(names((await all(alice.client, id, "", payer)).items)).toEqual(want);
  }
  expect(names((await old(alice.client, id)).items)).toEqual(cases[0][1]);
});

test("breaks same-instant ties newest creation first across pages", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);
  const dates = [
    "2026-03-01T10:00:00Z",
    "2026-03-01T12:00:00+02:00",
    "2026-03-01T05:00:00-05:00",
    "2026-03-01T10:00:00+00:00",
  ];
  for (const [i, date] of dates.entries()) {
    await add(alice.client, id, a, { name: `Tie ${i + 1}`, date });
  }
  const want = ["Tie 4", "Tie 3", "Tie 2", "Tie 1"];
  const first = await page(alice.client, id, "", "all", null, 2);
  expect(names(first.page)).toEqual(want.slice(0, 2));
  expect(first.isDone).toBe(false);
  const second = await page(
    alice.client,
    id,
    "",
    "all",
    first.continueCursor,
    2,
  );
  expect(names(second.page)).toEqual(want.slice(2));
  expect(second.isDone).toBe(true);
  expect(names((await old(alice.client, id)).items)).toEqual(want);
});

test("active search pagination respects payer filters", async () => {
  const t = makeTest();
  const { alice, bob, a, b, id } = await makePair(t);
  for (let i = 0; i < 10; i++) {
    const alicePaid = i % 2 === 0;
    await add(alicePaid ? alice.client : bob.client, id, alicePaid ? a : b, {
      name: `Active search ${i}`,
      date: `2026-02-${String(i + 1).padStart(2, "0")}`,
    });
  }
  const want = {
    all: Array.from({ length: 10 }, (_, i) => `Active search ${i}`),
    mine: Array.from({ length: 5 }, (_, i) => `Active search ${i * 2}`),
    theirs: Array.from({ length: 5 }, (_, i) => `Active search ${i * 2 + 1}`),
  };
  for (const payer of ["all", "mine", "theirs"] as const) {
    const { items, pages } = await all(alice.client, id, "active", payer, 3);
    expect(pages).toBeGreaterThan(1);
    expect(new Set(items.map((x) => x.expense._id)).size).toBe(items.length);
    expect(names(items).sort()).toEqual([...want[payer]].sort());
    if (payer !== "all") {
      for (const item of items) {
        expect(item.expense.paidBy).toBe(payer === "mine" ? a : b);
      }
    }
  }
});

test("search rejects invalid page sizes", async () => {
  const t = makeTest();
  const { alice, id } = await seed(t);
  for (const numItems of [0, -1, 1.5, 51]) {
    await expect(
      page(alice.client, id, "", "all", null, numItems),
    ).rejects.toThrow();
  }
});

test("unrelated users' balances survive edits and deletes", async () => {
  const t = makeTest();
  const alice = await createUser(t, "user_alice", "Alice");
  const bob = await createUser(t, "user_bob", "Bob");
  const charlie = await createUser(t, "user_charlie", "Charlie");
  const ab = await connect(alice.client, bob.client, bob.userId);
  const ac = await connect(alice.client, charlie.client, charlie.userId);
  const dinner = await add(alice.client, ab, alice.userId, {
    name: "Dinner",
    date: "2026-01-05",
    totalCost: 100,
  });
  const coffee = await add(bob.client, ab, bob.userId, {
    name: "Coffee",
    date: "2026-01-04",
    totalCost: 20,
  });
  const flight = await add(alice.client, ac, alice.userId, {
    name: "Flight",
    date: "2026-01-03",
    totalCost: 300,
  });
  const taxi = await add(charlie.client, ac, charlie.userId, {
    name: "Taxi",
    date: "2026-01-02",
    totalCost: 40,
  });
  const acBalances = async () => [
    await sum(alice.client, ac),
    await sum(charlie.client, ac),
  ];
  const abBalances = async () => [
    await sum(alice.client, ab),
    await sum(bob.client, ab),
  ];
  const beforeAC = await acBalances();
  await alice.client.mutation(updateQ, {
    id: dinner._id,
    connectionId: ab,
    totalCost: 80,
    paidBy: bob.userId,
    splitEqually: true,
  });
  await alice.client.mutation(deleteQ, { id: coffee._id });
  expect(await acBalances()).toEqual(beforeAC);
  const afterAB = await abBalances();
  await alice.client.mutation(updateQ, {
    id: taxi._id,
    connectionId: ac,
    totalCost: 100,
    paidBy: alice.userId,
    splitEqually: true,
  });
  await alice.client.mutation(deleteQ, { id: flight._id });
  expect(await abBalances()).toEqual(afterAB);
  expect(await acBalances()).not.toEqual(beforeAC);
});

test("edits and deletes refresh search, filters, ordering, and summary", async () => {
  const t = makeTest();
  const { alice, b, id } = await seed(t);
  const ca = alice.client;
  const initial = (await old(ca, id)).items;
  const dinner = initial.find((x) => x.expense.name === "Dinner at Luigi")!;
  const groceries = initial.find((x) => x.expense.name === "Weekly groceries")!;
  await ca.mutation(updateQ, {
    id: dinner.expense._id,
    connectionId: id,
    name: "Updated Flight",
    date: "2025-12-31T12:00:00.000Z",
    totalCost: 80,
    currency: "USD",
    category: "Travel",
    paidBy: b,
    splitEqually: true,
  });
  expect((await all(ca, id, "dinner")).items).toEqual([]);
  const afterEdit = await old(ca, id);
  const flight = (await all(ca, id, "flight")).items;
  expect(flight).toEqual([byId(afterEdit.items, dinner.expense._id)]);
  expect(names((await all(ca, id, "travel")).items)).toEqual([
    "Updated Flight",
  ]);
  expect(names((await all(ca, id)).items)).toEqual([
    "Taxi ride",
    "Weekly groceries",
    "Coffee beans",
    "Updated Flight",
  ]);
  expect(names((await all(ca, id, "", "mine")).items)).toEqual([
    "Weekly groceries",
  ]);
  expect((await sum(ca, id)).totalBalance).toBe(-40);
  await ca.mutation(deleteQ, { id: groceries.expense._id });
  expect((await all(ca, id, "grocer")).items).toEqual([]);
  expect((await all(ca, id)).items).toEqual((await old(ca, id)).items);
  expect((await sum(ca, id)).totalBalance).toBe(-70);
});

test("summary and search enforce auth and isolate connections", async () => {
  const t = makeTest();
  const { client: A, userId: a } = await createUser(t, "user_alice", "Alice");
  const { client: B, userId: b } = await createUser(t, "user_bob", "Bob");
  const { client: C, userId: c } = await createUser(
    t,
    "user_charlie",
    "Charlie",
  );
  const ab = await connect(A, B, b);
  const ac = await connect(A, C, c);
  const abLunch = await add(A, ab, a, { name: "Lunch", date: "2026-01-05" });
  await add(B, ab, b, { name: "Coffee", date: "2026-01-04", totalCost: 20 });
  const acLunch = await add(A, ac, a, {
    name: "Lunch",
    date: "2026-01-06",
    totalCost: 300,
  });
  await add(C, ac, c, { name: "Coffee", date: "2026-01-03", totalCost: 40 });
  const unknown = clientFor(t, "user_unknown");
  for (const [reader, error] of [
    [t, /Not authenticated/],
    [unknown, /User not found/],
    [C, /Unauthorized|not a participant/i],
  ] as const) {
    await expect(sum(reader, ab)).rejects.toThrow(error);
    await expect(page(reader, ab)).rejects.toThrow(error);
  }
  for (const [reader, id, user, totalBalance] of [
    [A, ab, { _id: b, name: "Bob" }, 40],
    [B, ab, { _id: a, name: "Alice" }, -40],
    [A, ac, { _id: c, name: "Charlie" }, 130],
    [C, ac, { _id: a, name: "Alice" }, -130],
  ] as const) {
    expect(await sum(reader, id)).toMatchObject({ user, totalBalance });
  }
  const abOld = await old(A, ab);
  const abAll = await all(A, ab);
  expect(abAll.items).toEqual(abOld.items);
  expect(abAll.items.map((x) => x.expense._id)).not.toContain(acLunch._id);
  const wantCoffee = abOld.items.find((x) => x.expense.name === "Coffee");
  expect((await all(A, ab, "coffee")).items).toEqual([wantCoffee]);
  for (const [id, lunch] of [
    [ab, abLunch],
    [ac, acLunch],
  ] as const) {
    expect(
      (await all(A, id, "lunch", "mine")).items.map((x) => x.expense._id),
    ).toEqual([lunch._id]);
  }
  for (const [reader, id, balance] of [
    [B, ab, 10],
    [C, ac, 20],
  ] as const) {
    expect((await all(reader, id, "coffee")).items[0].balance).toBe(balance);
  }
});
