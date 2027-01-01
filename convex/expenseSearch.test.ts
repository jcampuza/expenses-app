/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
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
const old = (c: Reader, id: Cid) => c.query(oldQ, { connectionId: id });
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

async function all(c: Reader, id: Cid, search = "", payer: Payer = "all") {
  const items: Item[] = [];
  let cursor: string | null = null;
  for (let pages = 1; pages <= 20; pages++) {
    const result = await page(c, id, search, payer, cursor);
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
    expect(await sum(c, id)).toEqual({ user, totalBalance: total });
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
    expect(await sum(reader, id)).toEqual({ user, totalBalance });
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
