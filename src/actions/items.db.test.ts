import { count, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { settableClock } from "../clock.ts";
import { action, actionItem } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { DiscordError } from "../discord/port.ts";
import { createTestApp, TEST_START, type TestApp } from "../testing/app.ts";
import { snowflake } from "../testing/fixtures.ts";
import { CANCELLED } from "./execute.ts";
import { FLUSH_RESULTS } from "./items.ts";
import { MAY_NOT_HAVE_BEEN_DELIVERED } from "./report.ts";
import { defineAction } from "./steps.ts";
import { UNFINISHED } from "./unfinished.ts";
import { LEASE_MS, requestCancel } from "./store.ts";

const hooks = {
  item: (_key: string): Promise<void> => Promise.resolve(),
  after: (): Promise<void> => Promise.resolve(),
};

const member = (n: number) => ({
  key: snowflake(n),
  label: `<@${snowflake(n)}>`,
});

const plan = z.array(z.object({ key: z.string(), label: z.string() }));

const planOf = (size: number) =>
  Array.from({ length: size }, (_, index) => member(index + 1));

const roles = defineAction({
  kind: "test.bulk-roles",
  bulk: true,
  input: z.object({ count: z.number() }),
  singletonKey: () => "test.bulk-roles",
  async run(ctx, input) {
    const members = await ctx.step("plan", async () => planOf(input.count), {
      result: plan,
    });
    await ctx.forEachItem(
      "roles",
      members,
      async ({ key }) => {
        await hooks.item(key);
        await ctx.discord.addRole(key, "900", "test");
      },
      { label: "Roles" },
    );
    await ctx.step("after", () => hooks.after());
  },
});

const dms = defineAction({
  kind: "test.bulk-dms",
  bulk: true,
  input: z.object({ count: z.number() }),
  async run(ctx, input) {
    const members = await ctx.step("plan", async () => planOf(input.count), {
      result: plan,
    });
    await ctx.forEachItem(
      "dms",
      members,
      async ({ key }) => {
        await hooks.item(key);
        await ctx.discord.sendDm(key, { content: "hi" });
      },
      { label: "DMs", mode: "once" },
    );
  },
});

const both = defineAction({
  kind: "test.bulk-both",
  bulk: true,
  input: z.object({ count: z.number() }),
  async run(ctx, input) {
    const members = planOf(input.count);
    await ctx.forEachItem("roles", members, async ({ key }) => {
      await hooks.item(key);
      await ctx.discord.addRole(key, "900", "test");
    });
    await ctx.forEachItem(
      "dms",
      members,
      async ({ key }) => {
        await ctx.discord.sendDm(key, { content: "hi" });
      },
      { mode: "once" },
    );
  },
});

let database: TestDatabase;
const bots: TestApp[] = [];

const instance = async (offsetMs = 0) => {
  const clock = settableClock(new Date(TEST_START.getTime() + offsetMs));
  const bot = await createTestApp({
    db: database.db,
    clock,
    actions: [roles, dms, both],
  });
  bots.push(bot);
  return bot;
};

const submit = (bot: TestApp, kind: string, input: unknown) =>
  bot.app.actions.submit(kind, input, { source: "system" }).then((row) => row!);

const hold = (key: string) => {
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  hooks.item = (current) => {
    if (current !== key) return Promise.resolve();
    arrived.resolve();
    return release.promise;
  };
  return { arrived: arrived.promise, release: () => release.resolve() };
};

const load = async (id: number) => {
  const [row] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, id));
  return row!;
};

const itemCounts = async (id: number) => {
  const rows = await database.db
    .select({ status: actionItem.status, count: count() })
    .from(actionItem)
    .where(eq(actionItem.actionId, id))
    .groupBy(actionItem.status);
  return Object.fromEntries(rows.map((row) => [row.status, row.count]));
};

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(() => {
  hooks.item = () => Promise.resolve();
  hooks.after = () => Promise.resolve();
  for (const bot of bots.splice(0)) bot.stop();
});

afterAll(async () => {
  await database.drop();
});

test("100 members: one insert, batched flushes, and three permanent failures give PARTIAL naming them", async () => {
  const bot = await instance();
  for (let n = 0; n < 3; n += 1) {
    bot.discord.failNext("addRole", new DiscordError("permission"));
  }
  const before = database.db.statements();
  const row = await submit(bot, roles.kind, { count: 100 });
  await bot.app.actions.drain();

  const [record, savePlan, insertItems, finish, claimInDrain] = [1, 1, 1, 1, 1];
  const flushes = 2 * Math.ceil(100 / FLUSH_RESULTS);
  expect(database.db.statements() - before).toBeLessThanOrEqual(
    record + savePlan + insertItems + flushes + finish + claimInDrain,
  );
  expect(await itemCounts(row.id)).toEqual({ DONE: 97, FAILED: 3 });
  const ended = await load(row.id);
  expect(ended).toMatchObject({
    status: "PARTIAL",
    progress: { total: 100, done: 97, failed: 3 },
  });
  expect(ended.report).toMatchObject({
    lines: ["plan: done.", "Roles: 97 of 100 done, 3 failed.", "after: done."],
    problems: [1, 2, 3].map((n) => ({
      label: member(n).label,
      status: "FAILED",
      note: "I am missing a Discord permission for that.",
    })),
  });
});

test("five transient failures in a row end the pass and leave untried items for later without an attempt", async () => {
  const bot = await instance();
  let tried = 0;
  hooks.item = () => {
    tried += 1;
    return Promise.reject(new DiscordError("unavailable"));
  };
  const row = await submit(bot, roles.kind, { count: 100 });
  await bot.app.actions.drain();

  const attempts = await database.db
    .select({ attempts: actionItem.attempts, count: count() })
    .from(actionItem)
    .where(eq(actionItem.actionId, row.id))
    .groupBy(actionItem.attempts);
  expect(tried).toBe(5);
  expect((await load(row.id)).status).toBe("QUEUED");
  expect(
    Object.fromEntries(attempts.map((r) => [r.attempts, r.count])),
  ).toEqual({
    0: 95,
    1: 5,
  });

  hooks.item = () => Promise.resolve();
  bot.clock.advance(LEASE_MS);
  await bot.app.actions.drain();
  expect(await itemCounts(row.id)).toEqual({ DONE: 100 });
});

test("a crash mid-run resumes without redoing finished items, and pre-marked DMs become WARNED", async () => {
  const crashed = await instance();
  const { arrived } = hold(member(60).key);
  const row = await submit(crashed, dms.kind, { count: 100 });
  await arrived;

  hooks.item = () => Promise.resolve();
  const next = await instance(LEASE_MS + 1);
  await next.app.actions.drain();

  expect(next.discord.calls.map((call) => call.args[0])).toEqual(
    planOf(100)
      .slice(75)
      .map((m) => m.key),
  );
  expect(await itemCounts(row.id)).toEqual({ DONE: 75, WARNED: 25 });
  const ended = await load(row.id);
  expect(ended.status).toBe("PARTIAL");
  expect(ended.report).toMatchObject({
    problems: planOf(75)
      .slice(50)
      .map((m) => ({ label: m.label, note: MAY_NOT_HAVE_BEEN_DELIVERED })),
  });
});

test("an action that runs out of attempts mid fan-out reports and settles the items it reached", async () => {
  const crashed = await instance();
  const { arrived } = hold(member(60).key);
  const row = await submit(crashed, dms.kind, { count: 100 });
  await arrived;
  await database.db
    .update(action)
    .set({ maxAttempts: 1 })
    .where(eq(action.id, row.id));

  hooks.item = () => Promise.resolve();
  const next = await instance(LEASE_MS + 1);
  await next.app.actions.drain();

  expect(next.discord.calls).toEqual([]);
  expect(await itemCounts(row.id)).toEqual({
    DONE: 50,
    WARNED: 25,
    SKIPPED: 25,
  });
  expect(await load(row.id)).toMatchObject({
    status: "FAILED",
    report: {
      lines: [
        "plan: done.",
        `dms: 50 of 100 done, 25 ${MAY_NOT_HAVE_BEEN_DELIVERED}, 25 skipped.`,
        `Stopped: ${UNFINISHED}`,
      ],
    },
  });
});

test("a second launch with the same singletonKey is refused until the first has ended", async () => {
  const bot = await instance();
  const { arrived, release } = hold(member(1).key);
  const first = await submit(bot, roles.kind, { count: 2 });
  await arrived;

  await expect(submit(bot, roles.kind, { count: 2 })).rejects.toThrow(
    `Already running as A-${first.id}`,
  );
  release();
  await bot.app.actions.drain();
  const third = await submit(bot, roles.kind, { count: 2 });
  await bot.app.actions.drain();

  expect((await load(first.id)).status).toBe("SUCCEEDED");
  expect((await load(third.id)).status).toBe("SUCCEEDED");
});

test("cancel leaves the rest SKIPPED and the action CANCELLED", async () => {
  const bot = await instance();
  const { arrived, release } = hold(member(10).key);
  const row = await submit(bot, roles.kind, { count: 100 });
  await arrived;

  expect(await requestCancel(database.db, row.id, TEST_START)).toBe("RUNNING");
  release();
  await bot.app.actions.drain();

  expect(await itemCounts(row.id)).toEqual({ DONE: 50, SKIPPED: 50 });
  expect(await load(row.id)).toMatchObject({
    status: "CANCELLED",
    report: {
      headline: CANCELLED,
      lines: expect.arrayContaining(["Roles: 50 of 100 done, 50 skipped."]),
    },
  });
});

test("a finished fan-out with failures keeps the action PARTIAL when a later step is retried", async () => {
  const bot = await instance();
  bot.discord.failNext("addRole", new DiscordError("permission"));
  let failing = true;
  hooks.after = () => {
    if (!failing) return Promise.resolve();
    failing = false;
    return Promise.reject(new DiscordError("unavailable"));
  };
  const row = await submit(bot, roles.kind, { count: 2 });
  await bot.app.actions.drain();
  expect((await load(row.id)).status).toBe("QUEUED");

  bot.clock.advance(5_000);
  await bot.app.actions.drain();
  expect((await load(row.id)).status).toBe("PARTIAL");
});

test("cancelling a fan-out that was requeued mid-run settles its items", async () => {
  const bot = await instance();
  const { arrived, release } = hold(member(60).key);
  const row = await submit(bot, roles.kind, { count: 100 });
  await arrived;
  const stopped = bot.app.actions.stop();
  release();
  await stopped;
  expect(await requestCancel(database.db, row.id, TEST_START)).toBe("QUEUED");

  const next = await instance();
  await next.app.actions.drain();

  expect(await itemCounts(row.id)).toEqual({ DONE: 60, SKIPPED: 40 });
  expect((await load(row.id)).status).toBe("CANCELLED");
});

test("cancelling a requeued action whose first step is a fan-out settles its items", async () => {
  const bot = await instance();
  const { arrived, release } = hold(member(2).key);
  const row = await submit(bot, both.kind, { count: 3 });
  await arrived;
  const stopped = bot.app.actions.stop();
  release();
  await stopped;
  expect(await requestCancel(database.db, row.id, TEST_START)).toBe("QUEUED");

  const next = await instance();
  await next.app.actions.drain();

  expect(next.discord.calls).toEqual([]);
  expect(await itemCounts(row.id)).toEqual({ DONE: 2, SKIPPED: 1 });
  expect(await load(row.id)).toMatchObject({
    status: "CANCELLED",
    report: {
      headline: CANCELLED,
      lines: ["roles: 2 of 3 done, 1 skipped."],
    },
  });
});

test("two fan-outs over the same members keep their own items", async () => {
  const bot = await instance();
  const row = await submit(bot, both.kind, { count: 3 });
  await bot.app.actions.drain();

  expect(bot.discord.calls.map((call) => call.method)).toEqual([
    ...Array.from({ length: 3 }, () => "addRole"),
    ...Array.from({ length: 3 }, () => "sendDm"),
  ]);
  expect(await itemCounts(row.id)).toEqual({ DONE: 6 });
});

test("a rate limit that ends the action after an hour settles its items in the report", async () => {
  const bot = await instance();
  hooks.item = (key) =>
    key === member(2).key
      ? Promise.reject(
          new DiscordError("rate_limited", "paused", { retryAfterMs: 30_000 }),
        )
      : Promise.resolve();
  const row = await submit(bot, roles.kind, { count: 3 });
  await bot.app.actions.drain();
  expect((await load(row.id)).status).toBe("QUEUED");

  bot.clock.advance(61 * 60_000);
  await bot.app.actions.drain();

  expect(await itemCounts(row.id)).toEqual({ DONE: 1, SKIPPED: 2 });
  expect(await load(row.id)).toMatchObject({
    status: "FAILED",
    report: {
      lines: expect.arrayContaining(["Roles: 1 of 3 done, 2 skipped."]),
    },
  });
});
