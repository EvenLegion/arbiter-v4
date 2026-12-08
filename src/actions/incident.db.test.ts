import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { DiscordError } from "../discord/port.ts";
import { createTestApp, type TestApp } from "../testing/app.ts";
import { defineAction } from "./steps.ts";

const ERROR_CHANNEL = "300000000000000001";

const joining = defineAction({
  kind: "test.joining",
  input: z.object({ userId: z.string() }),
  describe: ({ userId }) => `A member joining: <@${userId}>`,
  async run(ctx) {
    await ctx.step(
      "welcome",
      () => ctx.discord.sendMessage("400000000000000001", { content: "Hi" }),
      { label: "Welcome", required: false },
    );
  },
});

let database: TestDatabase;
let bot: TestApp | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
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

test("a gateway action left partly done posts once, and a repeat is counted, not posted", async () => {
  bot = await createTestApp({
    db: database.db,
    actions: [joining],
    env: { ERROR_CHANNEL_ID: ERROR_CHANNEL },
  });
  const { actions } = bot.app;
  actions.start();
  for (const userId of ["7", "8"]) {
    bot.discord.failNext("sendMessage", new DiscordError("permission"));
    await actions.submit(joining.kind, { userId }, { source: "event" });
    await settle();
  }
  const posts = bot.discord.data.messages.filter(
    (m) => m.channelId === ERROR_CHANNEL,
  );
  expect(posts).toHaveLength(1);
  expect(JSON.stringify(posts[0]?.message)).toContain("A member joining: <@7>");
});
