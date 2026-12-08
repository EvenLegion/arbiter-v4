import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { action, event, eventChannel, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildMember, snowflake } from "../../testing/fixtures.ts";

const host = buildMember();
const other = buildMember();
const stranger = buildMember();
const channel = (n: number) => snowflake(710_000 + n);

let database: TestDatabase;
let bot: TestApp;
let discord: FakeDiscord;

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord({
    members: [host, other, stranger],
    voiceChannels: [1, 2, 3, 4, 5].map((n) => ({
      id: channel(n),
      name: `Voice ${n}`,
      parentId: null,
    })),
  });
  bot = await createTestApp({ db: database.db, discord });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

const run = async (kind: string, input: object, actor: string) => {
  const row = await bot.app.actions.submit(kind, input, {
    source: "command",
    actorDiscordUserId: actor,
  });
  await bot.app.actions.drain();
  const [done] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, row!.id));
  return done!;
};

const draftOn = async (voice: string, actor: string, name: string) => {
  discord.data.voice = { [voice]: [buildMember({ userId: actor })] };
  const input = { tier: "TIER_1", name, expected_duration: 60 };
  expect(await run("event.setup", input, actor)).toMatchObject({
    status: "SUCCEEDED",
  });
  const [row] = await database.db
    .select({ id: event.id })
    .from(event)
    .where(eq(event.name, name));
  return row!.id;
};

const children = (eventId: number) =>
  database.db
    .select({ channelId: eventChannel.channelId })
    .from(eventChannel)
    .where(
      and(
        eq(eventChannel.eventSessionId, eventId),
        eq(eventChannel.kind, "CHILD_VC"),
      ),
    );

const sends = () =>
  discord.calls.filter((call) => call.method === "sendMessage").length;

test("the parent channel and a channel reserved by another event are refused; adding the same child twice leaves one row", async () => {
  const mine = await draftOn(channel(1), host.userId, "Night Op");
  await draftOn(channel(2), other.userId, "Day Op");
  discord.data.voice = {};

  const add = (channelId: string, rename?: string) =>
    run(
      "event.add-channel",
      { event: mine, channel: channelId, rename },
      host.userId,
    );

  expect(await add(channel(1))).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("already the Main channel") },
  });
  expect(await add(channel(2))).toMatchObject({
    status: "FAILED",
    report: {
      headline: expect.stringContaining("reserved by the event **Day Op**"),
    },
  });
  expect(await children(mine)).toEqual([]);

  const before = sends();
  const statements = database.db.statements();
  expect(await add(channel(3))).toMatchObject({ status: "SUCCEEDED" });
  expect(database.db.statements() - statements).toBe(14);
  expect(sends() - before).toBe(3);

  const renames = discord.calls.filter((c) => c.method === "renameChannel");
  const again = await add(channel(3), "Overflow");
  expect(again).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: expect.stringContaining("already tracked") },
  });
  expect(sends() - before).toBe(3);
  expect(discord.calls.filter((c) => c.method === "renameChannel").length).toBe(
    renames.length + 1,
  );
  expect(await children(mine)).toEqual([{ channelId: channel(3) }]);
});

test("an operator the bot has never saved can add a channel, and the row names them", async () => {
  const mine = await draftOn(channel(4), host.userId, "Dusk Op");
  discord.data.voice = {};

  const add = () =>
    run(
      "event.add-channel",
      { event: mine, channel: channel(5) },
      stranger.userId,
    );
  const statements = database.db.statements();
  expect(await add()).toMatchObject({ status: "SUCCEEDED" });
  expect(database.db.statements() - statements).toBe(15);
  expect(await add()).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: expect.stringContaining("already tracked") },
  });
  expect(await children(mine)).toEqual([{ channelId: channel(5) }]);
  const [row] = await database.db
    .select({ discordUserId: user.discordUserId })
    .from(eventChannel)
    .innerJoin(user, eq(user.id, eventChannel.addedByUserId))
    .where(eq(eventChannel.channelId, channel(5)));
  expect(row).toEqual({ discordUserId: stranger.userId });
});
