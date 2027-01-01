/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  dualClientId,
  productionUrl,
  rehearsalUrl,
  workosIssuer,
} from "../shared/workos-preview";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const makeTest = () => convexTest(schema, modules);
type T = ReturnType<typeof makeTest>;
type Client = ReturnType<T["withIdentity"]>;
type Link = {
  userId: Id<"users">;
  clerkTokenIdentifier: string;
  workosTokenIdentifier: string;
};

const clerkIssuer = "https://clerk.test";
const workos = workosIssuer(dualClientId(rehearsalUrl)!);
const deploymentUrl = rehearsalUrl;
const clerkToken = (subject: string) => `${clerkIssuer}|${subject}`;
const workosToken = (subject: string) => `${workos}|${subject}`;

const as = (
  t: T,
  tokenIdentifier: string,
  email: string,
  name: string,
): Client => {
  const [issuer, subject] = tokenIdentifier.split("|");
  return t.withIdentity({ issuer, subject, tokenIdentifier, email, name });
};

const setRollout = (
  t: T,
  mode: "clerk" | "pilot" | "workos",
  frozen: boolean,
  pilots: Id<"users">[] = [],
  url = deploymentUrl,
) =>
  t.mutation(internal.rollout.set, {
    deploymentUrl: url,
    mode,
    frozen,
    pilots,
  });

const migrate = (t: T, apply: boolean, links: Link[], url = deploymentUrl) =>
  t.mutation(internal.identityMigration.migrate, {
    deploymentUrl: url,
    apply,
    links,
  });

const userCount = (t: T) =>
  t.run(async (ctx) => (await ctx.db.query("users").take(200)).length);

const linkRows = (t: T) =>
  t.run(async (ctx) => await ctx.db.query("identityLinks").take(200));

const state = (t: T) =>
  t.run(async (ctx) => ({
    users: await ctx.db.query("users").take(200),
    invitations: await ctx.db.query("invitations").take(200),
    connections: await ctx.db.query("user_connections").take(200),
  }));

const ledger = async (
  alice: Client,
  bob: Client,
  connectionId: Id<"user_connections">,
) => ({
  alice: await alice.query(api.expenses.getSharedExpenses, { connectionId }),
  bob: await bob.query(api.expenses.getSharedExpenses, { connectionId }),
});

async function seed(t: T) {
  const aliceClerk = as(
    t,
    clerkToken("user_clerk_a"),
    "alice@example.com",
    "Alice",
  );
  const bobClerk = as(t, clerkToken("user_clerk_b"), "bob@example.com", "Bob");
  const a = await aliceClerk.mutation(api.user.persist, {});
  const b = await bobClerk.mutation(api.user.persist, {});
  expect(a.status).toBe("created");
  expect(b.status).toBe("created");

  const { invitationLink } = await aliceClerk.mutation(
    api.invitations.getInvitationLink,
    {},
  );
  await bobClerk.mutation(api.invitations.acceptInvitation, {
    token: invitationLink.split("/").pop()!,
  });
  const [connection] = await aliceClerk.query(
    api.connections.getConnectedUsers,
    {},
  );
  const connectionId = connection.connectionId;
  await t.run(async (ctx) => {
    await ctx.db.insert("exchange_rates", {
      currency: "MXN",
      rate: 20,
      date: "2026-01-01",
    });
  });
  await aliceClerk.mutation(api.expenses.addExpense, {
    name: "Dinner",
    date: "2026-01-01",
    totalCost: 100,
    currency: "USD",
    connectionId,
    paidBy: a.userId,
    splitEqually: true,
  });
  await aliceClerk.mutation(api.expenses.addExpense, {
    name: "Taxi",
    date: "2026-01-02",
    totalCost: 400,
    currency: "MXN",
    connectionId,
    paidBy: b.userId,
    splitEqually: true,
  });

  const links: Link[] = [
    {
      userId: a.userId,
      clerkTokenIdentifier: clerkToken("user_clerk_a"),
      workosTokenIdentifier: workosToken("user_workos_a"),
    },
    {
      userId: b.userId,
      clerkTokenIdentifier: clerkToken("user_clerk_b"),
      workosTokenIdentifier: workosToken("user_workos_b"),
    },
  ];
  return {
    aliceClerk,
    bobClerk,
    a: a.userId,
    b: b.userId,
    connectionId,
    links,
  };
}

beforeEach(() => {
  vi.stubEnv("CONVEX_CLOUD_URL", rehearsalUrl);
  vi.stubEnv("NEXT_PUBLIC_CLERK_FRONTEND_API_URL", clerkIssuer);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test("production and rehearsal trust distinct WorkOS issuers and default to Clerk", async () => {
  const t = makeTest();
  expect(dualClientId(productionUrl)).not.toBe(dualClientId(rehearsalUrl));
  for (const url of [
    rehearsalUrl,
    productionUrl,
    `${productionUrl}.invalid`,
    `${rehearsalUrl}.invalid`,
  ]) {
    vi.stubEnv("CONVEX_CLOUD_URL", url);
    vi.resetModules();
    const { default: config } = await import("./auth.config");
    expect(config.providers[0]).toMatchObject({
      domain: clerkIssuer,
      applicationID: "convex",
    });
    if (url === rehearsalUrl || url === productionUrl) {
      expect(config.providers[1]).toMatchObject({
        issuer: workosIssuer(dualClientId(url)!),
        jwks: `https://api.workos.com/sso/jwks/${dualClientId(url)}`,
        algorithm: "RS256",
      });
      expect(await t.query(api.rollout.current, {})).toEqual({
        mode: "clerk",
        frozen: false,
      });
    } else {
      expect(config.providers).toHaveLength(1);
      await expect(setRollout(t, "clerk", true, [], url)).rejects.toThrow();
      await expect(migrate(t, false, [], url)).rejects.toThrow(/approved/);
    }
  }
});

test("production pilot accepts only the linked production issuer", async () => {
  vi.stubEnv("CONVEX_CLOUD_URL", productionUrl);
  const t = makeTest();
  const { a, links } = await seed(t);
  const issuer = workosIssuer(dualClientId(productionUrl)!);
  const productionLinks = links.map((link) => ({
    ...link,
    workosTokenIdentifier: link.workosTokenIdentifier.replace(workos, issuer),
  }));
  await setRollout(t, "clerk", true, [], productionUrl);
  await expect(migrate(t, true, links, productionUrl)).rejects.toThrow();
  await migrate(t, true, productionLinks, productionUrl);
  await setRollout(t, "pilot", true, [a], productionUrl);
  const lookup = (origin: string) =>
    as(t, `${origin}|user_workos_a`, "alice@example.com", "Alice").query(
      api.user.getCurrentUserForPersistence,
      {},
    );
  expect(await lookup(workos)).toBeNull();
  expect((await lookup(issuer))?._id).toBe(a);
  await setRollout(t, "clerk", true, [], productionUrl);
  expect(await lookup(issuer)).toBeNull();
});

test("migrates and cuts over an existing ledger to WorkOS, then rolls back to Clerk", async () => {
  const t = makeTest();
  const { aliceClerk, bobClerk, a, b, connectionId, links } = await seed(t);
  const baseline = await ledger(aliceClerk, bobClerk, connectionId);
  expect(baseline.alice.totalBalance).toBe(40);
  expect(baseline.bob.totalBalance).toBe(-40);
  const stateBefore = await state(t);

  const workosAlice = as(
    t,
    workosToken("user_workos_a"),
    "alice@example.com",
    "Alice",
  );
  const workosBob = as(
    t,
    workosToken("user_workos_b"),
    "bob@example.com",
    "Bob",
  );
  const unknown = as(
    t,
    workosToken("user_workos_unknown"),
    "alice@example.com",
    "Alice",
  );
  const newClerk = as(
    t,
    clerkToken("user_clerk_new"),
    "new@example.com",
    "New",
  );
  const addExpense = {
    name: "Frozen attempt",
    date: "2026-01-05",
    totalCost: 10,
    currency: "USD",
    connectionId,
    paidBy: a,
    splitEqually: true,
  };

  await expect(
    workosAlice.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  expect(await migrate(t, false, links)).toEqual({ inserted: 2, unchanged: 0 });
  expect(await linkRows(t)).toHaveLength(0);
  await expect(migrate(t, true, links)).rejects.toThrow();
  await expect(
    migrate(t, false, links, "https://wrong.convex.cloud"),
  ).rejects.toThrow();

  await setRollout(t, "clerk", true);
  await expect(
    setRollout(t, "clerk", true, [], "https://wrong.convex.cloud"),
  ).rejects.toThrow();
  expect(
    (await aliceClerk.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(a);
  await expect(newClerk.mutation(api.user.persist, {})).rejects.toThrow();
  await expect(
    aliceClerk.mutation(api.expenses.addExpense, addExpense),
  ).rejects.toThrow();
  expect(await userCount(t)).toBe(2);

  expect(await migrate(t, true, links)).toEqual({ inserted: 2, unchanged: 0 });
  expect(await linkRows(t)).toHaveLength(2);
  expect(await migrate(t, true, links)).toEqual({ inserted: 0, unchanged: 2 });
  await expect(
    workosAlice.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();

  await setRollout(t, "clerk", false);
  await expect(setRollout(t, "pilot", true, [a])).rejects.toThrow();
  await setRollout(t, "clerk", true);
  await expect(setRollout(t, "pilot", false, [a])).rejects.toThrow();
  await setRollout(t, "pilot", true, [a]);

  expect(
    (await workosAlice.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(a);
  expect(await ledger(workosAlice, bobClerk, connectionId)).toEqual(baseline);
  await expect(
    workosBob.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  await expect(unknown.mutation(api.user.persist, {})).rejects.toThrow();
  expect(
    (await bobClerk.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(b);
  expect(await userCount(t)).toBe(2);

  await expect(setRollout(t, "workos", false)).rejects.toThrow();
  await setRollout(t, "workos", true);
  expect(
    (await workosAlice.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(a);
  expect(
    (await workosBob.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(b);
  expect(await ledger(workosAlice, workosBob, connectionId)).toEqual(baseline);
  await expect(
    aliceClerk.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  await expect(
    bobClerk.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  await expect(unknown.mutation(api.user.persist, {})).rejects.toThrow();
  expect(await userCount(t)).toBe(2);

  await setRollout(t, "workos", false);
  await workosAlice.mutation(api.expenses.addExpense, {
    name: "Post-cutover",
    date: "2026-01-03",
    totalCost: 40,
    currency: "USD",
    connectionId,
    paidBy: a,
    splitEqually: true,
  });
  const afterCutover = await ledger(workosAlice, workosBob, connectionId);
  expect(afterCutover.alice.totalBalance).toBe(60);
  expect(afterCutover.bob.totalBalance).toBe(-60);

  await setRollout(t, "clerk", true);
  await expect(
    workosAlice.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  await expect(
    workosBob.query(api.user.getCurrentUserAuthenticated, {}),
  ).rejects.toThrow();
  expect(
    (await aliceClerk.query(api.user.getCurrentUserAuthenticated, {}))._id,
  ).toBe(a);
  expect(await ledger(aliceClerk, bobClerk, connectionId)).toEqual(
    afterCutover,
  );

  await setRollout(t, "clerk", false);
  await aliceClerk.mutation(api.expenses.addExpense, {
    name: "Rollback write",
    date: "2026-01-04",
    totalCost: 20,
    currency: "USD",
    connectionId,
    paidBy: b,
    splitEqually: true,
  });
  const afterRollback = await ledger(aliceClerk, bobClerk, connectionId);
  expect(afterRollback.alice.totalBalance).toBe(50);
  expect(afterRollback.bob.totalBalance).toBe(-50);
  expect(await state(t)).toEqual(stateBefore);
});

test("migration dry-runs, applies idempotently, and rejects conflicts atomically", async () => {
  const t = makeTest();
  const { links } = await seed(t);
  await expect(migrate(t, true, links)).rejects.toThrow();
  expect(await linkRows(t)).toHaveLength(0);
  expect(await migrate(t, false, links)).toEqual({ inserted: 2, unchanged: 0 });
  expect(await linkRows(t)).toHaveLength(0);

  await setRollout(t, "clerk", true);
  const conflicts: Link[][] = [
    [links[0]],
    [{ ...links[0], clerkTokenIdentifier: clerkToken("user_wrong") }, links[1]],
    [
      {
        ...links[0],
        workosTokenIdentifier: "https://other.test|user_workos_a",
      },
      links[1],
    ],
    [
      { ...links[0], workosTokenIdentifier: workosToken("user_shared") },
      { ...links[1], workosTokenIdentifier: workosToken("user_shared") },
    ],
    [...links, { ...links[0], workosTokenIdentifier: workosToken("user_dup") }],
  ];
  for (const conflict of conflicts) {
    await expect(migrate(t, true, conflict)).rejects.toThrow();
    expect(await linkRows(t)).toHaveLength(0);
  }
  await expect(migrate(t, false, conflicts[0])).rejects.toThrow();

  expect(await migrate(t, true, links)).toEqual({ inserted: 2, unchanged: 0 });
  const applied = await linkRows(t);
  const changedUser: Link[] = [
    { ...links[0], workosTokenIdentifier: workosToken("user_workos_new") },
    links[1],
  ];
  const stolenToken: Link[] = [
    links[0],
    { ...links[1], workosTokenIdentifier: links[0].workosTokenIdentifier },
  ];
  for (const conflict of [changedUser, stolenToken, [links[0]]]) {
    await expect(migrate(t, true, conflict)).rejects.toThrow();
    expect(await linkRows(t)).toEqual(applied);
  }
  expect(await migrate(t, false, links)).toEqual({ inserted: 0, unchanged: 2 });
  expect(await migrate(t, true, links)).toEqual({ inserted: 0, unchanged: 2 });
  expect(await linkRows(t)).toEqual(applied);
});
