import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { createDb } from "../db/client.ts";
import { action } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { createLog } from "../log.ts";
import { createTestApp, TEST_START, type TestApp } from "../testing/app.ts";
import { commandInteraction } from "../testing/interaction.ts";
import { RetryLater } from "./errors.ts";
import { execute, NOT_STARTED, NOT_STARTED_LIMIT_MS } from "./execute.ts";
import { Reschedule } from "./interrupts.ts";
import { defineAction } from "./steps.ts";
import { createActions } from "./worker.ts";
import {
  claimActions,
  insertAction,
  LEASE_MS,
  renewLeases,
  saveSteps,
} from "./store.ts";

let database: TestDatabase;
let bot: TestApp;
let release = Promise.withResolvers<void>();
let ran = 0;

const simple = defineAction({
  kind: "test.simple",
  input: z.object({ who: z.string().optional() }),
  async run(ctx) {
    ran += 1;
    await ctx.step("reply", () => Promise.resolve("ok"));
  },
});

const committing = defineAction({
  kind: "test.committing",
  input: z.object({}),
  async run(ctx) {
    await ctx.commit("save", () => Promise.resolve());
  },
});

const held = defineAction({
  kind: "test.held",
  input: z.object({}),
  async run(ctx) {
    await ctx.step("first", () => release.promise);
    await ctx.step("second", () => Promise.resolve());
  },
});

const waiting = defineAction({
  kind: "test.waiting",
  input: z.object({ retry: z.boolean() }),
  async run(ctx, { retry }) {
    await ctx.step("draft", () => Promise.resolve(), { label: "Draft" });
    if (retry) throw new RetryLater("Discord did not answer");
    throw new Reschedule(60_000);
  },
});

beforeAll(async () => {
  database = await createTestDatabase();
  bot = await createTestApp({
    db: database.db,
    actions: [simple, committing, held, waiting],
  });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

const load = async (id: number) => {
  const [row] = await bot.app.db.select().from(action).where(eq(action.id, id));
  return row;
};

const queued = (kind: string) =>
  insertAction(
    bot.app.db,
    { kind, payload: {}, source: "system" },
    { now: TEST_START, runningOn: null },
  );

test("recording the same interaction twice stores one action", async () => {
  const { ix } = commandInteraction("simple");
  ran = 0;
  await bot.app.actions.record(ix, simple);
  await bot.app.actions.record(ix, simple);
  await bot.app.actions.drain();

  const rows = await bot.app.db
    .select()
    .from(action)
    .where(eq(action.dedupeKey, ix.id));
  expect(rows.map((row) => row.status)).toEqual(["SUCCEEDED"]);
  expect(ran).toBe(1);
});

test("a simple action's bookkeeping is 2 statements, 3 with a commit step", async () => {
  const { db, actions } = bot.app;
  const claimInDrain = 1;
  for (const [definition, expected] of [
    [simple, 2],
    [committing, 3],
  ] as const) {
    const before = db.statements();
    await actions.record(commandInteraction("x").ix, definition);
    await actions.drain();
    expect(db.statements() - before).toBe(expected + claimInDrain);
  }
});

test("two claimers on one database never claim the same action", async () => {
  const ids = new Set<number>();
  for (let n = 0; n < 12; n += 1) ids.add((await queued(simple.kind))!.id);
  const log = createLog("silent");
  const pools = [
    createDb(database.url, { log }),
    createDb(database.url, { log }),
  ];
  const claimed: Record<string, number[]> = { a: [], b: [] };
  for (let round = 0; round < 4; round += 1) {
    await Promise.all(
      pools.map(async (pool, index) => {
        const workerId = index === 0 ? "a" : "b";
        const rows = await claimActions(pool, {
          workerId,
          now: TEST_START,
          kinds: [simple.kind],
          bulkKinds: [],
          interactiveKinds: [],
          free: 4,
          bulkFree: 0,
        });
        claimed[workerId]!.push(...rows.map((row) => row.id));
        for (const row of rows) expect(row.startedAt).toEqual(TEST_START);
      }),
    );
  }
  await Promise.all(pools.map((pool) => pool.close()));

  const all = [...claimed.a!, ...claimed.b!];
  expect(new Set(all).size).toBe(all.length);
  expect(new Set(all)).toEqual(ids);
});

test("an expired lease is reclaimed with attempts + 1, fencing out the earlier run, and an unknown kind is never claimed", async () => {
  const { db } = bot.app;
  const [crashed] = await Promise.all([
    insertAction(
      db,
      { kind: committing.kind, payload: {}, source: "system" },
      { now: TEST_START, runningOn: "gone" },
    ),
    queued("test.unknown"),
  ]);
  const claim = (now: Date) =>
    claimActions(db, {
      workerId: "next",
      now,
      kinds: [committing.kind],
      bulkKinds: [],
      interactiveKinds: [],
      free: 4,
      bulkFree: 1,
    });

  expect(await claim(new Date(TEST_START.getTime() + LEASE_MS - 1))).toEqual(
    [],
  );
  const later = new Date(TEST_START.getTime() + LEASE_MS + 1);
  const rows = await claim(later);
  expect(rows.map((row) => [row.id, row.attempts, row.workerId])).toEqual([
    [crashed!.id, 1, "next"],
  ]);
  expect(await claim(later)).toEqual([]);

  const [again] = await claim(new Date(later.getTime() + LEASE_MS + 1));
  const owner = { id: crashed!.id, workerId: "next" };
  expect(
    await saveSteps(db, { ...owner, attempts: 1 }, {}, later),
  ).toBeUndefined();
  expect(
    await saveSteps(db, { ...owner, attempts: 2 }, {}, later),
  ).toBeDefined();
  expect(again?.attempts).toBe(2);
});

test("a worker never reclaims an action it is still running, even after its lease", async () => {
  const { db } = bot.app;
  const mine = await insertAction(
    db,
    { kind: committing.kind, payload: {}, source: "system" },
    { now: TEST_START, runningOn: "self" },
  );
  const rows = await claimActions(db, {
    workerId: "self",
    now: new Date(TEST_START.getTime() + LEASE_MS + 1),
    kinds: [committing.kind],
    bulkKinds: [],
    interactiveKinds: [],
    free: 4,
    bulkFree: 0,
    running: [mine!.id],
  });
  expect(rows.map((row) => row.id)).not.toContain(mine!.id);
  await db.delete(action).where(eq(action.id, mine!.id));
});

test("renewing leases extends only the actions this worker holds at that attempt", async () => {
  const { db } = bot.app;
  const mine = await insertAction(
    db,
    { kind: committing.kind, payload: {}, source: "system" },
    { now: TEST_START, runningOn: "renewer" },
  );
  const later = new Date(TEST_START.getTime() + 30_000);
  const leaseOf = async () => (await load(mine!.id))?.leaseUntil;

  await renewLeases(db, "other", [{ id: mine!.id, attempts: 0 }], later);
  await renewLeases(db, "renewer", [{ id: mine!.id, attempts: 1 }], later);
  expect(await leaseOf()).toEqual(new Date(TEST_START.getTime() + LEASE_MS));

  for (let run = 0; run < 2; run += 1) {
    await renewLeases(db, "renewer", [{ id: mine!.id, attempts: 0 }], later);
    expect(await leaseOf()).toEqual(new Date(later.getTime() + LEASE_MS));
  }
  await db.delete(action).where(eq(action.id, mine!.id));
});

test("an action recorded more than a day ago that never started is dropped", async () => {
  const { db } = bot.app;
  const old = await insertAction(
    db,
    { kind: simple.kind, payload: {}, source: "system" },
    {
      now: new Date(TEST_START.getTime() - NOT_STARTED_LIMIT_MS - 1),
      runningOn: null,
    },
  );
  await db
    .update(action)
    .set({
      createdAt: new Date(TEST_START.getTime() - NOT_STARTED_LIMIT_MS - 1),
    })
    .where(eq(action.id, old!.id));
  await bot.app.actions.drain();

  expect(await load(old!.id)).toMatchObject({
    status: "CANCELLED",
    report: { headline: NOT_STARTED },
  });
});

test("the committed hook fires as soon as a commit lands, before the action ends", async () => {
  const kinds: string[] = [];
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const slow = defineAction({
    kind: "test.slow-commit",
    input: z.object({}),
    async run(ctx) {
      await ctx.commit("save", () => Promise.resolve());
      await ctx.step("wait", async () => {
        reached.resolve();
        await gate.promise;
      });
    },
  });
  const actions = createActions(bot.app, [slow], {
    committed: (kind) => kinds.push(kind),
  });
  await actions.submit(slow.kind, {}, { source: "system" });
  await reached.promise;
  expect(kinds).toEqual([slow.kind]);
  gate.resolve();
  await actions.drain();
  expect(kinds).toEqual([slow.kind]);
});

test("stop() returns running actions to QUEUED with no attempt counted", async () => {
  release = Promise.withResolvers<void>();
  const row = await bot.app.actions.submit(held.kind, {}, { source: "system" });
  expect(row?.status).toBe("RUNNING");

  const stopped = bot.app.actions.stop();
  release.resolve();
  expect(await stopped).toBe(1);

  expect(await load(row!.id)).toMatchObject({
    status: "QUEUED",
    attempts: 0,
    workerId: null,
    leaseUntil: null,
    steps: { first: { status: "done", label: "first" } },
  });
});

test("one claim statement takes the bulk action and the interactive ones, never a second bulk one", async () => {
  const { db } = bot.app;
  const insert = (kind: string) =>
    insertAction(
      db,
      { kind, payload: {}, source: "system" },
      { now: TEST_START, runningOn: null },
    );
  for (const kind of ["union.bulk", "union.bulk", "union.a", "union.a"]) {
    await insert(kind);
  }
  await insert("union.a");

  const before = db.statements();
  const rows = await claimActions(db, {
    workerId: "union",
    now: TEST_START,
    kinds: ["union.a"],
    bulkKinds: ["union.bulk"],
    interactiveKinds: ["union.a"],
    free: 4,
    bulkFree: 1,
  });

  expect(db.statements() - before).toBe(1);
  expect(rows.map((row) => row.kind).toSorted()).toEqual([
    "union.a",
    "union.a",
    "union.a",
    "union.bulk",
  ]);
});

const at = (offset: number) => new Date(TEST_START.getTime() + offset);

test("with background actions queued ahead of an interactive one and one free slot, the claim takes the interactive one", async () => {
  const { db } = bot.app;
  const insert = (kind: string, offset: number) =>
    insertAction(
      db,
      { kind, payload: {}, source: "system" },
      { now: at(offset), runningOn: null },
    );
  await insert("first.background", 0);
  await insert("first.bulk", 1);
  await insert("first.background", 2);
  const command = await insert("first.command", 3);

  const claim = () =>
    claimActions(db, {
      workerId: "first",
      now: at(10),
      kinds: ["first.background", "first.command"],
      bulkKinds: ["first.bulk"],
      interactiveKinds: ["first.command"],
      free: 1,
      bulkFree: 1,
    });

  expect((await claim()).map((row) => row.id)).toEqual([command!.id]);
  expect((await claim()).map((row) => row.kind)).toEqual(["first.background"]);
  expect((await claim()).map((row) => row.kind)).toEqual(["first.bulk"]);

  await insert("only.background", 8);
  const older = await insert("only.background", 5);
  const [next] = await claimActions(db, {
    workerId: "first",
    now: at(10),
    kinds: ["only.background"],
    bulkKinds: [],
    interactiveKinds: [],
    free: 1,
    bulkFree: 0,
  });
  expect(next?.id).toBe(older!.id);

  await insert("member.event", 11);
  const urgentBulk = await insert("urgent.bulk", 12);
  const [bulk] = await claimActions(db, {
    workerId: "first",
    now: at(20),
    kinds: ["member.event"],
    bulkKinds: ["urgent.bulk"],
    interactiveKinds: ["urgent.bulk"],
    free: 1,
    bulkFree: 1,
  });
  expect(bulk?.id).toBe(urgentBulk!.id);
});

let requeues = 0;

const start = async (retry: boolean) => {
  requeues += 1;
  const token = `requeue-${requeues}`;
  const row = await insertAction(
    bot.app.db,
    {
      kind: waiting.kind,
      payload: { retry },
      source: "command",
      actorDiscordUserId: "42",
      replyToken: token,
      replyExpiresAt: new Date(TEST_START.getTime() + 900_000),
    },
    { now: TEST_START, runningOn: "requeuer" },
  );
  const edits = () =>
    bot.discord.calls.filter((call) => call.args[0] === token).length;
  return { row: row!, edits };
};
const execution = (stopping: boolean) => ({
  services: bot.app,
  definition: waiting,
  workerId: "requeuer",
  stopping: () => stopping,
});

test("a requeue edits the reply only when its transition succeeded and the delay is over 5 s", async () => {
  const stale = await start(false);
  await execute(execution(false), { ...stale.row, attempts: 1 });
  const stopped = await start(false);
  await execute(execution(true), stopped.row);
  const backoff = await start(true);
  await execute(execution(false), backoff.row);
  const rescheduled = await start(false);
  await execute(execution(false), rescheduled.row);

  expect([stale, stopped, backoff, rescheduled].map((r) => r.edits())).toEqual([
    0, 0, 0, 1,
  ]);
  for (const { row } of [stopped, backoff, rescheduled]) {
    expect(await load(row.id)).toMatchObject({ status: "QUEUED" });
  }
});
