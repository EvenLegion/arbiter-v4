import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import { settableClock } from "../clock.ts";
import { action } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { createTestApp, TEST_START, type TestApp } from "../testing/app.ts";
import { QUEUED_NOTICE_MS, queuedText } from "./delivery.ts";
import { defineAction } from "./steps.ts";
import { REPLY_TTL_MS } from "./worker.ts";

const gate = { release: Promise.withResolvers<void>() };

const blocker = defineAction({
  kind: "test.blocker",
  bulk: true,
  input: z.object({}),
  async run(ctx) {
    await ctx.step("wait", () => gate.release.promise);
  },
});

const waiter = defineAction({
  kind: "test.waiter",
  bulk: true,
  input: z.object({}),
  async run(ctx) {
    await ctx.step("go", () => Promise.resolve());
  },
});

let database: TestDatabase;
let bot: TestApp | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  gate.release.resolve();
  vi.useRealTimers();
  await bot?.app.actions.stop();
  bot?.stop();
});

afterAll(async () => {
  await database.drop();
});

async function settle(): Promise<void> {
  const pool = database.db.$client;
  for (let quiet = 0; quiet < 3;) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const idle = pool.waitingCount === 0 && pool.idleCount === pool.totalCount;
    quiet = idle ? quiet + 1 : 0;
  }
}

test("a caller's action still queued after 5 s is told what it waits behind", async () => {
  const clock = settableClock(TEST_START);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  bot = await createTestApp({
    db: database.db,
    clock,
    actions: [blocker, waiter],
  });
  const { actions } = bot.app;
  actions.start();
  const first = await actions.submit(blocker.kind, {}, { source: "system" });
  for (let tries = 0; tries < 50; tries += 1) {
    await settle();
    const [row] = await database.db
      .select({ status: action.status })
      .from(action)
      .where(eq(action.id, first!.id));
    if (row?.status === "RUNNING") break;
  }
  const queued = await actions.submit(
    waiter.kind,
    {},
    {
      source: "command",
      actorDiscordUserId: "5",
      replyToken: "token",
      replyExpiresAt: new Date(TEST_START.getTime() + REPLY_TTL_MS),
    },
  );
  expect(queued?.status).toBe("QUEUED");

  clock.advance(QUEUED_NOTICE_MS - 1);
  await vi.advanceTimersByTimeAsync(QUEUED_NOTICE_MS - 1);
  expect(bot.discord.calls).toEqual([]);

  clock.advance(1);
  await vi.advanceTimersByTimeAsync(1);
  await settle();
  expect(bot.discord.calls).toHaveLength(1);
  expect(bot.discord.calls[0]).toMatchObject({
    method: "editReply",
    args: ["token", { content: queuedText(`A-${queued!.id}`, first!.id) }],
  });
});
