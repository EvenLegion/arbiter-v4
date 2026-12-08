import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { event, eventChannel, eventTier } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { DiscordError } from "../../discord/port.ts";
import { createTestApp, TEST_START, type TestApp } from "../../testing/app.ts";
import { buildEvent, buildMember, snowflake } from "../../testing/fixtures.ts";
import { ensureUsers } from "../members/store.ts";

const ERROR_CHANNEL = "300000000000000001";

let database: TestDatabase;
let bot: TestApp | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await bot?.tracker.stop();
  bot?.stop();
});

afterAll(async () => {
  await database.drop();
});

test("a dropped attendance tick posts one incident naming the event", async () => {
  const { db } = database;
  const [host] = await ensureUsers(db, [buildMember()]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const [created] = await db
    .insert(event)
    .values(
      buildEvent(
        { hostUserId: host!.id, eventTierId: tier!.id },
        {
          name: "Op Nightfall",
          state: "ACTIVE",
          startedAt: new Date(TEST_START.getTime() - 120_000),
          trackingLastTickAt: new Date(TEST_START.getTime() - 120_000),
        },
      ),
    )
    .returning({ id: event.id });
  await db.insert(eventChannel).values({
    eventSessionId: created!.id,
    channelId: snowflake(800_001),
    kind: "PARENT_VC",
    addedByUserId: host!.id,
  });
  bot = await createTestApp({ db, env: { ERROR_CHANNEL_ID: ERROR_CHANNEL } });
  await bot.tracker.reload();
  bot.discord.failNext("voiceMembers", new DiscordError("unavailable"));
  await bot.tracker.check();
  await vi.waitFor(() => {
    expect(
      bot!.discord.data.messages.filter((m) => m.channelId === ERROR_CHANNEL),
    ).toHaveLength(1);
  });
  const [post] = bot.discord.data.messages;
  expect(JSON.stringify(post?.message)).toContain(
    "Attendance not confirmed · Op Nightfall",
  );
});
