import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { settableClock } from "../clock.ts";
import { action, user } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { DiscordError } from "../discord/port.ts";
import { createTestApp, TEST_START, type TestApp } from "../testing/app.ts";
import { buildUser } from "../testing/fixtures.ts";
import { MAX_ATTEMPTS, RATE_LIMITED_FOR_MS, UserError } from "./errors.ts";
import { MAY_NOT_HAVE_BEEN_DELIVERED } from "./report.ts";
import { defineAction, enteredFirstTime } from "./steps.ts";
import { LEASE_MS } from "./store.ts";

const never = () => new Promise<never>(() => undefined);

const hooks = {
  insideCommit: (): Promise<void> => Promise.resolve(),
  afterCommit: (): Promise<void> => Promise.resolve(),
  beforeDm: (): Promise<void> => Promise.resolve(),
  beforeRole: (): Promise<void> => Promise.resolve(),
  beforeEdit: (): Promise<void> => Promise.resolve(),
};

const rename = defineAction({
  kind: "test.rename",
  input: z.object({ userId: z.string(), from: z.string(), to: z.string() }),
  async run(ctx, input) {
    const id = await ctx.commit(
      "rename",
      async (tx) => {
        const [row] = await tx
          .update(user)
          .set({ discordNickname: input.to })
          .where(
            and(
              eq(user.discordUserId, input.userId),
              eq(user.discordNickname, input.from),
            ),
          )
          .returning({ id: user.id });
        if (row === undefined)
          throw new UserError("Already renamed.", "Nothing more to do.");
        await hooks.insideCommit();
        return row.id;
      },
      { label: "Nickname saved", result: z.string() },
    );
    await ctx.step("after", () => hooks.afterCommit());
    return `Renamed ${id}`;
  },
});

const notify = defineAction({
  kind: "test.notify",
  input: z.object({ userId: z.string(), required: z.boolean().optional() }),
  async run(ctx, { userId, required = false }) {
    await ctx.step(
      "role",
      async () => {
        await hooks.beforeRole();
        await ctx.discord.addRole(userId, "900", "test");
      },
      { label: "Badge role", required },
    );
    await ctx.step("edit", async () => {
      await hooks.beforeEdit();
      await ctx.discord.editMessage("1", "2", { content: "edited" });
    });
    await ctx.step(
      "dm",
      async () => {
        await hooks.beforeDm();
        await ctx.discord.sendDm(userId, { content: "hi" });
      },
      { label: "DM", mode: "once", required: false },
    );
  },
});

const ordered = defineAction({
  kind: "test.ordered",
  input: z.object({}),
  async run(ctx) {
    await ctx.step("summary", () => Promise.resolve(), { label: "Summary" });
    await ctx.step("x", () => Promise.resolve(), { label: "X" });
    await ctx.step("edit", () =>
      ctx.discord.editMessage("1", "2", { content: "edited" }),
    );
    await ctx.step("role", () => ctx.discord.addRole("1", "900", "test"), {
      label: "Badge role",
      required: false,
    });
  },
});

const entries: boolean[] = [];

const marked = defineAction({
  kind: "test.marked",
  input: z.object({}),
  async run(ctx) {
    entries.push(await enteredFirstTime(ctx, "begun", "Begun"));
    await ctx.step("edit", () =>
      ctx.discord.editMessage("1", "2", { content: "edited" }),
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
    actions: [rename, notify, ordered, marked],
  });
  bots.push(bot);
  return bot;
};

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(() => {
  hooks.insideCommit = () => Promise.resolve();
  hooks.afterCommit = () => Promise.resolve();
  hooks.beforeDm = () => Promise.resolve();
  hooks.beforeRole = () => Promise.resolve();
  hooks.beforeEdit = () => Promise.resolve();
  for (const bot of bots.splice(0)) bot.stop();
});

afterAll(async () => {
  await database.drop();
});

const load = async (id: number) => {
  const [row] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, id));
  return row!;
};

const nickname = async (userId: string) => {
  const [row] = await database.db
    .select({ nickname: user.discordNickname })
    .from(user)
    .where(eq(user.discordUserId, userId));
  return row?.nickname;
};

const submit = (bot: TestApp, kind: string, input: unknown) =>
  bot.app.actions.submit(kind, input, { source: "system" }).then((row) => row!);

const limit = () =>
  new DiscordError("rate_limited", "paused", { retryAfterMs: 60_000 });

const onLastAttempt = async (bot: TestApp, input: unknown) => {
  const [row] = await database.db
    .insert(action)
    .values({
      kind: notify.kind,
      payload: input,
      source: "system",
      status: "QUEUED",
      attempts: MAX_ATTEMPTS - 1,
      runAt: bot.clock.now(),
    })
    .returning({ id: action.id });
  return row!.id;
};

const reached = (hook: "afterCommit" | "beforeDm" | "insideCommit") => {
  const arrived = Promise.withResolvers<void>();
  hooks[hook] = () => {
    arrived.resolve();
    return never();
  };
  return arrived.promise;
};

test("a crash after the commit resumes at the next step; a second action is refused", async () => {
  const [member] = await database.db
    .insert(user)
    .values(buildUser({ discordNickname: "Old" }))
    .returning();
  const input = { userId: member!.discordUserId, from: "Old", to: "New" };
  const crashed = await instance();
  const arrived = reached("afterCommit");
  const row = await submit(crashed, rename.kind, input);
  await arrived;
  expect(await nickname(input.userId)).toBe("New");

  hooks.afterCommit = () => Promise.resolve();
  const next = await instance(LEASE_MS + 1);
  await next.app.actions.drain();
  const second = await submit(next, rename.kind, input);
  await next.app.actions.drain();

  expect(await load(row.id)).toMatchObject({
    status: "SUCCEEDED",
    attempts: 1,
    report: { headline: `Renamed ${member!.id}` },
  });
  expect(await load(second.id)).toMatchObject({
    status: "FAILED",
    report: { headline: "Already renamed. Nothing more to do." },
  });
});

test("a crash before the commit leaves nothing written", async () => {
  const [member] = await database.db
    .insert(user)
    .values(buildUser({ discordNickname: "Before" }))
    .returning();
  const input = { userId: member!.discordUserId, from: "Before", to: "After" };
  const bot = await instance();
  hooks.insideCommit = () => Promise.reject(new Error("process died"));
  const row = await submit(bot, rename.kind, input);
  await bot.app.actions.drain();

  expect(await nickname(input.userId)).toBe("Before");
  expect(await load(row.id)).toMatchObject({
    status: "QUEUED",
    attempts: 1,
    steps: {},
    lastError: "I hit an unexpected error.",
  });
});

test("a finished step is skipped on re-run", async () => {
  const bot = await instance();
  bot.discord.failNext("editMessage", new DiscordError("unavailable"));
  const row = await submit(bot, notify.kind, { userId: "1" });
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "QUEUED", attempts: 1 });

  bot.clock.advance(5_000);
  await bot.app.actions.drain();

  expect(await load(row.id)).toMatchObject({ status: "SUCCEEDED" });
  expect(bot.discord.calls.map((call) => call.method)).toEqual([
    "addRole",
    "editMessage",
    "sendDm",
  ]);
});

test("an interrupted once step becomes unknown, is not repeated, and the report says so", async () => {
  const crashed = await instance();
  const arrived = reached("beforeDm");
  const row = await submit(crashed, notify.kind, { userId: "1" });
  await arrived;

  const next = await instance(LEASE_MS + 1);
  await next.app.actions.drain();

  expect(next.discord.calls).toEqual([]);
  expect(await load(row.id)).toMatchObject({
    status: "PARTIAL",
    steps: { dm: { status: "unknown" } },
    report: {
      lines: expect.arrayContaining([`DM: ${MAY_NOT_HAVE_BEEN_DELIVERED}`]),
    },
  });
});

test("a permanent Discord error in an optional step ends PARTIAL", async () => {
  const bot = await instance();
  bot.discord.failNext("addRole", new DiscordError("permission"));
  const row = await submit(bot, notify.kind, { userId: "1" });
  await bot.app.actions.drain();

  expect(await load(row.id)).toMatchObject({
    status: "PARTIAL",
    report: {
      lines: [
        "Badge role: not done. I am missing a Discord permission for that. Give me that permission.",
        "edit: done.",
        "DM: done.",
      ],
    },
  });
});

test("a once step refused by a rate limit clears its mark and is sent after retryAfterMs", async () => {
  const bot = await instance();
  const refusal = new DiscordError("rate_limited", "paused", {
    retryAfterMs: 30_000,
  });
  bot.discord.failNext("sendDm", refusal);
  const row = await submit(bot, notify.kind, { userId: "1" });
  await bot.app.actions.drain();

  const waiting = await load(row.id);
  expect(waiting).toMatchObject({ status: "QUEUED", attempts: 0 });
  expect(waiting.steps).not.toHaveProperty("dm");
  expect(waiting.runAt.getTime() - TEST_START.getTime()).toBe(30_000);

  bot.clock.advance(30_000);
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "SUCCEEDED" });
  expect(bot.discord.calls.filter((c) => c.method === "sendDm")).toHaveLength(
    1,
  );
});

test("on the last attempt an optional retry step that fails transiently is skipped, and a shutdown after it does not run it again", async () => {
  const bot = await instance();
  bot.discord.failNext("addRole", new DiscordError("unavailable"));
  let stopped: Promise<number> | undefined;
  hooks.beforeEdit = () => {
    stopped = bot.app.actions.stop();
    return Promise.resolve();
  };
  const id = await onLastAttempt(bot, { userId: "1" });
  await bot.app.actions.drain();
  await stopped;
  expect(await load(id)).toMatchObject({
    status: "QUEUED",
    attempts: 4,
    steps: { role: { status: "unknown", effect: "retry" } },
  });

  hooks.beforeEdit = () => Promise.resolve();
  const next = await instance();
  await next.app.actions.drain();
  expect(next.discord.calls.map((call) => call.method)).toEqual(["sendDm"]);
  expect(await load(id)).toMatchObject({
    status: "PARTIAL",
    report: {
      lines: expect.arrayContaining([
        "Badge role: may or may not have been done; it did not complete before I stopped retrying.",
        "edit: done.",
        "DM: done.",
      ]),
    },
  });
});

test("an optional retry step is skipped for a bug on the last attempt and for a 429 after an hour, and a required step still fails", async () => {
  const bot = await instance();
  hooks.beforeRole = () => Promise.reject(new TypeError("boom"));
  const bug = await onLastAttempt(bot, { userId: "1" });
  await bot.app.actions.drain();
  expect(await load(bug)).toMatchObject({
    status: "PARTIAL",
    steps: { role: { status: "unknown", bug: "boom" } },
    report: {
      lines: expect.arrayContaining([
        "Badge role: may or may not have been done; it hit a bug (boom), so I skipped it.",
        "DM: done.",
      ]),
    },
  });

  hooks.beforeRole = () => Promise.resolve();
  bot.discord.failNext("addRole", limit());
  const limited = await onLastAttempt(bot, { userId: "1" });
  await bot.app.actions.drain();
  expect(await load(limited)).toMatchObject({ status: "QUEUED", attempts: 4 });
  bot.clock.advance(RATE_LIMITED_FOR_MS + 1);
  bot.discord.failNext("addRole", limit());
  await bot.app.actions.drain();
  expect(await load(limited)).toMatchObject({
    status: "PARTIAL",
    steps: { role: { status: "unknown", effect: "retry" } },
  });

  bot.discord.failNext("addRole", new DiscordError("unavailable"));
  const required = await onLastAttempt(bot, { userId: "1", required: true });
  await bot.app.actions.drain();
  expect(await load(required)).toMatchObject({ status: "FAILED" });
});

test("a report lists its steps in the order they ran after a requeue", async () => {
  const bot = await instance();
  bot.discord.failNext("editMessage", new DiscordError("unavailable"));
  bot.discord.failNext("addRole", new DiscordError("permission"));
  const row = await submit(bot, ordered.kind, {});
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "QUEUED" });

  bot.clock.advance(5_000);
  await bot.app.actions.drain();

  expect(await load(row.id)).toMatchObject({
    status: "PARTIAL",
    report: {
      lines: [
        "Summary: done.",
        "X: done.",
        "edit: done.",
        "Badge role: not done. I am missing a Discord permission for that. Give me that permission.",
      ],
      needsAttention: true,
    },
  });
});

test("a cancel that arrives just before a once step stops it unsent", async () => {
  const bot = await instance();
  hooks.beforeEdit = async () => {
    await database.db
      .update(action)
      .set({ cancelRequestedAt: TEST_START })
      .where(and(eq(action.kind, notify.kind), eq(action.status, "RUNNING")));
  };
  const row = await submit(bot, notify.kind, { userId: "1" });
  await bot.app.actions.drain();

  expect(bot.discord.calls.map((call) => call.method)).not.toContain("sendDm");
  const ended = await load(row.id);
  expect(ended.status).toBe("CANCELLED");
  expect(ended.steps).not.toHaveProperty("dm");
});

test("a marker commit reports a first entry once, and a rerun after a failed step as not the first", async () => {
  const bot = await instance();
  bot.discord.failNext("editMessage", new DiscordError("unavailable"));
  const row = await submit(bot, marked.kind, {});
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "QUEUED", attempts: 1 });

  bot.clock.advance(5_000);
  await bot.app.actions.drain();

  expect(await load(row.id)).toMatchObject({ status: "SUCCEEDED" });
  expect(entries).toEqual([true, false]);
});
