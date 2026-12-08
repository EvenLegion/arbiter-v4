import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { settableClock } from "../clock.ts";
import { action, actionItem } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { createTestApp, TEST_START, type TestApp } from "../testing/app.ts";
import { retryAction } from "./retry.ts";
import { defineAction } from "./steps.ts";

const writes = { count: 0 };

const award = defineAction({
  kind: "test.award",
  input: z.object({ userId: z.string() }),
  async run(ctx, { userId }) {
    await ctx.commit("save", () => {
      writes.count += 1;
      return Promise.resolve();
    });
    await ctx.step(
      "dm",
      () => ctx.discord.sendDm(userId, { content: "Well done" }),
      { mode: "once", required: false, label: "DM" },
    );
    await ctx.step("role", () => ctx.discord.addRole(userId, "900", "test"), {
      label: "Badge role",
    });
    return "Awarded.";
  },
});

const failedSteps = {
  save: { status: "done", label: "save", seq: 0 },
  dm: { status: "unknown", label: "DM", optional: true, seq: 1 },
  role: {
    status: "failed",
    label: "Badge role",
    reason: "I am missing a Discord permission for that.",
    kind: "permission",
    seq: 2,
  },
};

let database: TestDatabase;
const bots: TestApp[] = [];

const instance = async () => {
  const bot = await createTestApp({
    db: database.db,
    clock: settableClock(TEST_START),
    actions: [award],
  });
  bots.push(bot);
  return bot;
};

const insertFailed = async (values: {
  cause?: string;
  singletonKey?: string;
}) => {
  const [row] = await database.db
    .insert(action)
    .values({
      kind: award.kind,
      payload: { userId: "1" },
      source: "system",
      status: "FAILED",
      attempts: 5,
      steps: failedSteps,
      singletonKey: values.singletonKey ?? null,
      report: {
        headline: "Not done.",
        lines: [],
        status: "FAILED",
        cause: values.cause ?? "permission",
      },
      runAt: TEST_START,
      finishedAt: TEST_START,
    })
    .returning();
  return row!;
};

const load = async (id: number) => {
  const [row] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, id));
  return row!;
};

const retry = (id: number) =>
  database.db.transaction((tx) =>
    retryAction(tx, {
      id,
      by: "77",
      now: TEST_START,
      knows: (kind) => kind === award.kind,
    }),
  );

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(() => {
  writes.count = 0;
  for (const bot of bots.splice(0)) bot.stop();
});

afterAll(async () => {
  await database.drop();
});

test("a retried action runs its failed step again and repeats neither its commit nor an unknown DM", async () => {
  const bot = await instance();
  const row = await insertFailed({});
  await database.db.insert(actionItem).values([
    { actionId: row.id, key: "role:1", status: "FAILED" },
    { actionId: row.id, key: "save:1", status: "FAILED" },
  ]);

  expect(await retry(row.id)).toMatchObject({ id: row.id });
  expect(await load(row.id)).toMatchObject({
    status: "QUEUED",
    attempts: 0,
    retries: 1,
    retriedByDiscordUserId: "77",
    report: null,
  });
  const items = await database.db
    .select({ key: actionItem.key, status: actionItem.status })
    .from(actionItem)
    .where(eq(actionItem.actionId, row.id))
    .orderBy(actionItem.key);
  expect(items).toEqual([
    { key: "role:1", status: "PENDING" },
    { key: "save:1", status: "FAILED" },
  ]);

  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "PARTIAL" });
  expect(writes.count).toBe(0);
  expect(bot.discord.calls.map((call) => call.method)).toEqual(["addRole"]);
});

test("a refused action is not retried and is left as it was", async () => {
  const row = await insertFailed({ cause: "user" });
  expect(await retry(row.id)).toEqual({ reason: "refused" });
  expect(await load(row.id)).toMatchObject({ status: "FAILED", retries: 0 });
});

test("two retries of one action at once start it once", async () => {
  const row = await insertFailed({});
  const results = await Promise.all([retry(row.id), retry(row.id)]);
  expect(results).toContainEqual({
    id: row.id,
    kept: expect.anything(),
    actor: null,
  });
  expect(results).toContainEqual({ reason: "not_failed", status: "QUEUED" });
  expect(await load(row.id)).toMatchObject({ status: "QUEUED", retries: 1 });
});

test("a retry whose singleton key is held names the holder", async () => {
  const row = await insertFailed({ singletonKey: "sync" });
  const [holder] = await database.db
    .insert(action)
    .values({
      kind: award.kind,
      payload: { userId: "2" },
      source: "system",
      status: "QUEUED",
      singletonKey: "sync",
      runAt: new Date(TEST_START.getTime() + 3_600_000),
    })
    .returning();
  expect(await retry(row.id)).toEqual({ reason: "held", holder: holder!.id });
  expect(await load(row.id)).toMatchObject({ status: "FAILED" });
});
