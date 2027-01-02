/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const makeTest = () => convexTest(schema, modules);
type T = ReturnType<typeof makeTest>;
type Client = ReturnType<T["withIdentity"]>;
type Cid = Id<"user_connections">;
type Uid = Id<"users">;

const addQ = api.expenses.addExpense;
const updateQ = api.expenses.updateExpense;
const ledgerQ = api.expenses.getSharedExpenses;

const clientFor = (t: T, subject: string) =>
  t.withIdentity({
    subject,
    issuer: subject,
    tokenIdentifier: subject,
  });

async function makePair(t: T) {
  const alice = clientFor(t, "user_alice");
  const bob = clientFor(t, "user_bob");
  const aliceUser = await alice.mutation(api.user.persist, {});
  const bobUser = await bob.mutation(api.user.persist, {});
  const { invitationLink } = await alice.mutation(
    api.invitations.getInvitationLink,
    {},
  );
  await bob.mutation(api.invitations.acceptInvitation, {
    token: invitationLink.split("/").pop()!,
  });
  const [connection] = await alice.query(api.connections.getConnectedUsers, {});
  if (!connection) throw new Error("Connection was not created");
  return {
    alice,
    a: aliceUser.userId,
    b: bobUser.userId,
    id: connection.connectionId as Cid,
  };
}

const add = (
  client: Client,
  connectionId: Cid,
  paidBy: Uid,
  extra: Partial<{
    name: string;
    date: string;
    totalCost: number;
    currency: string;
    splitEqually: boolean;
  }> = {},
) =>
  client.mutation(addQ, {
    name: "Dinner",
    date: "2026-01-01",
    totalCost: 100,
    currency: "USD",
    connectionId,
    paidBy,
    splitEqually: true,
    ...extra,
  });

const update = (
  client: Client,
  id: Id<"expenses">,
  connectionId: Cid,
  paidBy: Uid,
  extra: Partial<{
    name: string;
    totalCost: number;
    currency: string;
    splitEqually: boolean;
  }> = {},
) =>
  client.mutation(updateQ, {
    id,
    connectionId,
    paidBy,
    splitEqually: true,
    ...extra,
  });

test("foreign-currency create and same-currency edit without amount preserve cost", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);
  await t.run(async (ctx) => {
    await ctx.db.insert("exchange_rates", {
      currency: "MXN",
      rate: 20,
      date: "2026-01-01",
    });
  });

  const created = await add(alice, id, a, {
    totalCost: 2000,
    currency: "MXN",
  });
  expect(created).toMatchObject({
    totalCost: 100,
    currency: "USD",
    originalCurrency: "MXN",
    originalTotalCost: 2000,
    exchangeRate: 20,
    conversionDate: "2026-01-01",
  });

  await t.run(async (ctx) => {
    await ctx.db.insert("exchange_rates", {
      currency: "MXN",
      rate: 10,
      date: "2026-01-02",
    });
  });
  const updated = await update(alice, created._id, id, a, {
    currency: "MXN",
  });
  expect(updated.expense).toMatchObject({
    totalCost: 100,
    currency: "USD",
    originalCurrency: "MXN",
    originalTotalCost: 2000,
    exchangeRate: 20,
    conversionDate: "2026-01-01",
  });
});

test("rejects switching currency without a new amount", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);
  await t.run(async (ctx) => {
    await ctx.db.insert("exchange_rates", {
      currency: "MXN",
      rate: 20,
      date: "2026-01-01",
    });
  });

  const mxn = await add(alice, id, a, {
    totalCost: 2000,
    currency: "MXN",
  });
  await expect(
    update(alice, mxn._id, id, a, { currency: "USD" }),
  ).rejects.toThrow();

  const usd = await add(alice, id, a, { currency: "USD" });
  await expect(
    update(alice, usd._id, id, a, { currency: "MXN" }),
  ).rejects.toThrow();
});

test("rejects negative and nonfinite amounts on add and update", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);
  const expense = await add(alice, id, a);

  for (const totalCost of [-1, Number.NaN, Infinity, -Infinity]) {
    await expect(add(alice, id, a, { totalCost })).rejects.toThrow();
    await expect(
      update(alice, expense._id, id, a, { totalCost }),
    ).rejects.toThrow();
  }
});

test("allows zero and persists splitEqually on add and update", async () => {
  const t = makeTest();
  const { alice, a, id } = await makePair(t);

  const added = await add(alice, id, a, {
    totalCost: 0,
    splitEqually: false,
  });
  expect(added).toMatchObject({ totalCost: 0, splitEqually: false });

  const updated = await update(alice, added._id, id, a, {
    totalCost: 0,
    splitEqually: true,
  });
  expect(updated.expense).toMatchObject({
    totalCost: 0,
    splitEqually: true,
  });

  const ledger = await alice.query(ledgerQ, { connectionId: id });
  expect(ledger.items[0]?.expense).toMatchObject({
    _id: added._id,
    totalCost: 0,
    splitEqually: true,
  });
});

test("name-only edit preserves existing payer and split and requires connectionId", async () => {
  const t = makeTest();
  const { alice, b, id } = await makePair(t);
  const expense = await add(alice, id, b, {
    name: "Before",
    splitEqually: false,
  });

  const updated = await update(alice, expense._id, id, b, {
    name: "After",
    splitEqually: false,
  });
  expect(updated.expense).toMatchObject({
    name: "After",
    paidBy: b,
    splitEqually: false,
  });

  await expect(
    // @ts-expect-error connectionId is required
    alice.mutation(updateQ, {
      id: expense._id,
      name: "Missing connection",
      paidBy: b,
      splitEqually: false,
    }),
  ).rejects.toThrow();
});
