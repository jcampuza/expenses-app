/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import {
  mcpTrialUrl,
  productionUrl,
  workosClientId,
  workosIssuer,
} from "../shared/workos";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const makeTest = () => convexTest(schema, modules);
type T = ReturnType<typeof makeTest>;
type Client = ReturnType<T["withIdentity"]>;
type ProfileClaims = {
  email?: string;
  name?: string;
  givenName?: string;
  familyName?: string;
};

const productionClientId = workosClientId(productionUrl);
const workos = workosIssuer(productionClientId);
const workosToken = (subject: string) => `${workos}|${subject}`;

const as = (
  t: T,
  tokenIdentifier: string,
  claims: ProfileClaims = {},
): Client => {
  const [issuer, subject] = tokenIdentifier.split("|");
  return t.withIdentity({
    issuer,
    subject,
    tokenIdentifier,
    ...claims,
  });
};

const ledger = async (
  alice: Client,
  bob: Client,
  connectionId: Id<"user_connections">,
) => ({
  alice: await alice.query(api.expenses.getSharedExpenses, { connectionId }),
  bob: await bob.query(api.expenses.getSharedExpenses, { connectionId }),
});

const dataState = (t: T) =>
  t.run(async (ctx) => ({
    expenses: await ctx.db.query("expenses").take(200),
    shares: await ctx.db.query("user_expenses").take(200),
    connections: await ctx.db.query("user_connections").take(200),
  }));

async function seed(t: T) {
  const alice = as(t, workosToken("user_alice"), {
    email: "alice@example.com",
    name: "Alice",
  });
  const bob = as(t, workosToken("user_bob"), {
    email: "bob@example.com",
    name: "Bob",
  });
  const a = await alice.mutation(api.user.persist, {});
  const b = await bob.mutation(api.user.persist, {});
  expect(a.status).toBe("created");
  expect(b.status).toBe("created");

  const { invitationLink } = await alice.mutation(
    api.invitations.getInvitationLink,
    {},
  );
  await bob.mutation(api.invitations.acceptInvitation, {
    token: invitationLink.split("/").pop()!,
  });
  const [connection] = await alice.query(api.connections.getConnectedUsers, {});
  const connectionId = connection.connectionId;
  await t.run(async (ctx) => {
    await ctx.db.insert("exchange_rates", {
      currency: "MXN",
      rate: 20,
      date: "2026-01-01",
    });
  });
  const dinner = await alice.mutation(api.expenses.addExpense, {
    name: "Dinner",
    date: "2026-01-01",
    totalCost: 100,
    currency: "USD",
    connectionId,
    paidBy: a.userId,
    splitEqually: true,
  });
  await alice.mutation(api.expenses.addExpense, {
    name: "Taxi",
    date: "2026-01-02",
    totalCost: 400,
    currency: "MXN",
    connectionId,
    paidBy: b.userId,
    splitEqually: true,
  });

  return {
    alice,
    bob,
    a: a.userId,
    b: b.userId,
    connectionId,
    dinnerId: dinner._id,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

test("delegated balances resolve only the deployment's exact subject and match the dashboard", async () => {
  const t = makeTest();
  const { alice, bob } = await seed(t);
  vi.stubEnv("CONVEX_CLOUD_URL", mcpTrialUrl);
  expect(
    await t.query(internal.mcp.balances, { subject: "user_alice" }),
  ).toBeNull();
  vi.stubEnv("CONVEX_CLOUD_URL", productionUrl);
  for (const [client, subject] of [
    [alice, "user_alice"],
    [bob, "user_bob"],
  ] as const) {
    const dashboard = await client.query(api.connections.getConnectedUsers, {});
    expect(await t.query(internal.mcp.balances, { subject })).toEqual(
      dashboard.map(({ name, totalBalance }) => ({ name, totalBalance })),
    );
  }
  expect((await t.fetch("/balances")).status).toBe(404);
});

test("auth config trusts only the production WorkOS issuer", async () => {
  expect(workos).toBe(
    `https://api.workos.com/user_management/${productionClientId}`,
  );
  vi.stubEnv("CONVEX_CLOUD_URL", productionUrl);
  vi.resetModules();
  const { default: config } = await import("./auth.config");

  expect(config.providers).toHaveLength(1);
  expect(config.providers[0]).toMatchObject({
    type: "customJwt",
    issuer: workos,
    jwks: `https://api.workos.com/sso/jwks/${productionClientId}`,
    algorithm: "RS256",
  });
});

test("resolves and persists users by direct WorkOS tokenIdentifier lookup", async () => {
  const t = makeTest();
  const aliceToken = workosToken("user_alice");
  const alice = as(t, aliceToken, {
    email: "alice@example.com",
    name: "Alice",
  });

  const created = await alice.mutation(api.user.persist, {});
  expect(created.status).toBe("created");
  expect(
    await alice.query(api.user.getCurrentUserForPersistence, {}),
  ).toMatchObject({
    _id: created.userId,
    name: "Alice",
    email: "alice@example.com",
    tokenIdentifier: aliceToken,
  });

  const renamed = as(t, aliceToken, {
    email: "alice.new@example.com",
    name: "Alice Updated",
  });
  expect(await renamed.mutation(api.user.persist, {})).toEqual({
    userId: created.userId,
    status: "updated",
  });
  expect(await renamed.mutation(api.user.persist, {})).toEqual({
    userId: created.userId,
    status: "no-change",
  });
  expect(
    (await renamed.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(created.userId);
  expect(
    await renamed.query(api.user.getCurrentUserForPersistence, {}),
  ).toMatchObject({
    _id: created.userId,
    name: "Alice Updated",
    email: "alice.new@example.com",
    tokenIdentifier: aliceToken,
  });
});

test("missing profile claims preserve stored fields and fall back for new users", async () => {
  const t = makeTest();
  const token = workosToken("user_claims");
  const named = as(t, token, {
    email: "claims@example.com",
    name: "Claims User",
  });
  const created = await named.mutation(api.user.persist, {});
  expect(created.status).toBe("created");

  const missing = as(t, token);
  expect(await missing.mutation(api.user.persist, {})).toEqual({
    userId: created.userId,
    status: "no-change",
  });
  expect(
    await missing.query(api.user.getCurrentUserForPersistence, {}),
  ).toMatchObject({
    _id: created.userId,
    name: "Claims User",
    email: "claims@example.com",
    tokenIdentifier: token,
  });

  const partialToken = workosToken("user_parts");
  const partial = as(t, partialToken, {
    givenName: "Ada",
    familyName: "Lovelace",
    email: "ada@example.com",
  });
  expect((await partial.mutation(api.user.persist, {})).status).toBe("created");
  expect(
    await partial.query(api.user.getCurrentUserForPersistence, {}),
  ).toMatchObject({
    name: "Ada Lovelace",
    email: "ada@example.com",
    tokenIdentifier: partialToken,
  });

  const anonymousToken = workosToken("user_anonymous");
  const anonymous = as(t, anonymousToken);
  expect((await anonymous.mutation(api.user.persist, {})).status).toBe(
    "created",
  );
  expect(
    await anonymous.query(api.user.getCurrentUserForPersistence, {}),
  ).toMatchObject({
    name: "Anonymous",
    email: "",
    tokenIdentifier: anonymousToken,
  });
});

test("rejects unauthenticated and unknown users before persistence", async () => {
  const t = makeTest();
  await expect(
    t.query(api.user.getCurrentUserForPersistence, {}),
  ).rejects.toThrow(/Not authenticated/);
  await expect(
    t.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow(/Not authenticated/);
  await expect(t.query(api.expenses.getMyExpenses, {})).rejects.toThrow(
    /Not authenticated/,
  );

  const unknown = as(t, workosToken("user_unknown"), {
    email: "unknown@example.com",
    name: "Unknown",
  });
  expect(
    await unknown.query(api.user.getCurrentUserForPersistence, {}),
  ).toBeNull();
  await expect(
    unknown.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow(/User not found/);
  await expect(unknown.query(api.expenses.getMyExpenses, {})).rejects.toThrow(
    /User not found/,
  );
});

test("never links accounts automatically by email", async () => {
  const t = makeTest();
  const legacyId = await t.run((ctx) =>
    ctx.db.insert("users", {
      name: "Legacy Alice",
      email: "alice@example.com",
      tokenIdentifier: "https://other-issuer.test|user_legacy_alice",
    }),
  );

  const first = as(t, workosToken("user_alice"), {
    email: "alice@example.com",
    name: "Alice",
  });
  const firstResult = await first.mutation(api.user.persist, {});
  expect(firstResult.status).toBe("created");
  expect(firstResult.userId).not.toBe(legacyId);

  const second = as(t, workosToken("user_alice_twin"), {
    email: "alice@example.com",
    name: "Alice Twin",
  });
  const secondResult = await second.mutation(api.user.persist, {});
  expect(secondResult.status).toBe("created");
  expect(secondResult.userId).not.toBe(firstResult.userId);
  expect(secondResult.userId).not.toBe(legacyId);

  expect(
    (await first.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(firstResult.userId);
  expect(
    (await second.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(secondResult.userId);
  expect(await first.query(api.expenses.getMyExpenses, {})).toEqual({
    expenses: [],
  });
  expect(await second.query(api.expenses.getMyExpenses, {})).toEqual({
    expenses: [],
  });
});

test("legacy indexing is gated, resumable and preserves the ledger", async () => {
  const t = makeTest();
  const { alice, connectionId, dinnerId } = await seed(t);
  const before = await dataState(t);
  await t.run(async (ctx) => {
    await ctx.db.patch("expenses", dinnerId, {
      pairKey: undefined,
      indexState: undefined,
      dateMs: undefined,
      searchText: "stale",
    });
    for (const row of before.shares.filter((s) => s.expenseId === dinnerId)) {
      await ctx.db.patch("user_expenses", row._id, { otherUserId: undefined });
    }
  });
  const search = () =>
    alice.query(api.expenses.searchSharedExpenses, {
      connectionId,
      search: "dinn",
      payer: "all",
      paginationOpts: { cursor: null, numItems: 25 },
    });
  expect(
    await t.mutation(internal.expenseIndex.backfill, { dryRun: true }),
  ).toEqual({ count: 1, more: false, invalid: [] });
  await expect(
    alice.query(api.expenses.getSharedSummary, { connectionId }),
  ).rejects.toThrow(/requires review/);
  expect(await search()).toMatchObject({ indexing: true, page: [] });
  expect(
    await t.mutation(internal.expenseIndex.backfill, { dryRun: false }),
  ).toEqual({ count: 1, more: false, invalid: [] });
  expect(
    await t.mutation(internal.expenseIndex.backfill, { dryRun: false }),
  ).toEqual({ count: 0, more: false, invalid: [] });
  await t.mutation(internal.balances.reconcile, {
    connectionId,
    dryRun: false,
  });
  expect(
    (await alice.query(api.expenses.getSharedSummary, { connectionId }))
      .totalBalance,
  ).toBe(40);
  const after = await dataState(t);
  expect(after.expenses).toEqual(before.expenses);
  expect(after.shares).toEqual(before.shares);
  expect(after.connections).toEqual(
    before.connections.map((row) => ({
      ...row,
      ledgerVersion: (row.ledgerVersion ?? 0) + 1,
    })),
  );
  expect((await search()).page.map((item) => item.expense._id)).toEqual([
    dinnerId,
  ]);
});

test("backfill resumes past a batch boundary and fails closed on invalid shares", async () => {
  const t = makeTest();
  const { a, b, alice, connectionId } = await seed(t);
  const last = await t.run(async (ctx) => {
    let missingShare: Id<"expenses"> | undefined;
    for (let i = 0; i < 51; i++) {
      const expenseId = await ctx.db.insert("expenses", {
        name: "Legacy",
        date: "2026-01-01",
        currency: "USD",
        totalCost: 10,
        paidBy: a,
      });
      await ctx.db.insert("user_expenses", {
        expenseId,
        userId: a,
        amountPaid: 10,
        amountOwed: 5,
      });
      if (i === 1) missingShare = expenseId;
      else
        await ctx.db.insert("user_expenses", {
          expenseId,
          userId: b,
          amountPaid: 0,
          amountOwed: 5,
        });
    }
    return missingShare!;
  });
  const run = () =>
    t.mutation(internal.expenseIndex.backfill, { dryRun: false });
  expect(await run()).toEqual({ count: 50, more: true, invalid: [last] });
  expect(await run()).toEqual({ count: 1, more: false, invalid: [] });
  expect(await run()).toEqual({ count: 0, more: false, invalid: [] });
  const summary = () =>
    alice.query(api.expenses.getSharedSummary, { connectionId });
  expect((await summary()).totalBalance).toBe(290);
  await t.run(async (ctx) => {
    expect((await ctx.db.get("expenses", last))?.pairKey).toBeUndefined();
    await ctx.db.insert("user_expenses", {
      expenseId: last,
      userId: b,
      amountPaid: 0,
      amountOwed: 5,
    });
  });
  await expect(summary()).rejects.toThrow(/requires review/);
  expect(
    await t.mutation(internal.expenseIndex.backfill, {
      dryRun: false,
      retryId: last,
    }),
  ).toEqual({ count: 1, more: false, invalid: [] });
  expect((await summary()).totalBalance).toBe(295);
});

test("keeps connection expense balances across both WorkOS users", async () => {
  const t = makeTest();
  const { alice, bob, a, b, connectionId } = await seed(t);

  const baseline = await ledger(alice, bob, connectionId);
  expect(baseline.alice.user).toEqual({ _id: b, name: "Bob" });
  expect(baseline.bob.user).toEqual({ _id: a, name: "Alice" });
  expect(baseline.alice.items).toHaveLength(2);
  expect(baseline.bob.items).toHaveLength(2);
  expect(baseline.alice.totalBalance).toBe(40);
  expect(baseline.bob.totalBalance).toBe(-40);
  expect(
    baseline.alice.items.find((item) => item.expense.name === "Dinner")
      ?.balance,
  ).toBe(50);
  expect(
    baseline.alice.items.find((item) => item.expense.name === "Taxi")?.balance,
  ).toBe(-10);

  const [aliceConnection] = await alice.query(
    api.connections.getConnectedUsers,
    {},
  );
  expect(aliceConnection).toMatchObject({
    connectionId,
    userId: b,
    name: "Bob",
    totalBalance: 40,
  });
  const [bobConnection] = await bob.query(
    api.connections.getConnectedUsers,
    {},
  );
  expect(bobConnection).toMatchObject({
    connectionId,
    userId: a,
    name: "Alice",
    totalBalance: -40,
  });

  await alice.mutation(api.expenses.addExpense, {
    name: "Post-cutover",
    date: "2026-01-03",
    totalCost: 40,
    currency: "USD",
    connectionId,
    paidBy: a,
    splitEqually: true,
  });
  const after = await ledger(alice, bob, connectionId);
  expect(after.alice.totalBalance).toBe(60);
  expect(after.bob.totalBalance).toBe(-60);
  expect(after.alice.items).toHaveLength(3);
  expect(after.bob.items).toHaveLength(3);
});

test("isolates connections, expenses, and accounts across WorkOS identities", async () => {
  const t = makeTest();
  const { alice, bob, a, b, connectionId, dinnerId } = await seed(t);
  const before = await dataState(t);

  const charlie = as(t, workosToken("user_charlie"), {
    email: "charlie@example.com",
    name: "Charlie",
  });
  const charlieUser = await charlie.mutation(api.user.persist, {});
  expect(charlieUser.status).toBe("created");
  expect(charlieUser.userId).not.toBe(a);
  expect(charlieUser.userId).not.toBe(b);

  await expect(
    charlie.query(api.expenses.getSharedExpenses, { connectionId }),
  ).rejects.toThrow(/Unauthorized/);
  await expect(
    charlie.query(api.connections.getConnectionById, { id: connectionId }),
  ).rejects.toThrow(/Unauthorized/);
  await expect(
    charlie.mutation(api.expenses.addExpense, {
      name: "Intrusion",
      date: "2026-01-03",
      totalCost: 10,
      currency: "USD",
      connectionId,
      paidBy: a,
      splitEqually: true,
    }),
  ).rejects.toThrow(/not a participant/);
  await expect(
    charlie.mutation(api.expenses.addExpense, {
      name: "Self intrusion",
      date: "2026-01-03",
      totalCost: 10,
      currency: "USD",
      connectionId,
      paidBy: charlieUser.userId,
      splitEqually: true,
    }),
  ).rejects.toThrow(/not a participant/);
  await expect(
    charlie.mutation(api.expenses.updateExpense, {
      id: dinnerId,
      name: "Tampered",
      connectionId,
      paidBy: a,
      splitEqually: true,
    }),
  ).rejects.toThrow(/not a participant/);
  await expect(
    charlie.mutation(api.expenses.deleteExpense, { id: dinnerId }),
  ).rejects.toThrow(/not a participant/);
  await expect(
    charlie.mutation(api.connections.deleteConnection, { connectionId }),
  ).rejects.toThrow(/Unauthorized/);

  expect(await charlie.query(api.expenses.getMyExpenses, {})).toEqual({
    expenses: [],
  });
  expect(await charlie.query(api.connections.getConnectedUsers, {})).toEqual(
    [],
  );
  expect(await dataState(t)).toEqual(before);

  const duplicateEmail = as(t, workosToken("user_alice_twin"), {
    email: "alice@example.com",
    name: "Alice Twin",
  });
  const twin = await duplicateEmail.mutation(api.user.persist, {});
  expect(twin.status).toBe("created");
  expect(twin.userId).not.toBe(a);
  expect(await duplicateEmail.query(api.expenses.getMyExpenses, {})).toEqual({
    expenses: [],
  });
  await expect(
    duplicateEmail.query(api.expenses.getSharedExpenses, { connectionId }),
  ).rejects.toThrow(/Unauthorized/);

  expect(
    (await alice.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(a);
  expect((await bob.query(api.user.getCurrentUserAuthenticated, {}))._id).toBe(
    b,
  );
  const baseline = await ledger(alice, bob, connectionId);
  expect(baseline.alice.totalBalance).toBe(40);
  expect(baseline.bob.totalBalance).toBe(-40);
  expect(baseline.alice.items).toHaveLength(2);
});
