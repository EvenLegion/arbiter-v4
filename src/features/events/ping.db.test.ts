import { desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import {
  action,
  event,
  eventChannel,
  eventTier,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { customId } from "../../discord/custom-id.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError, type ChannelAccess } from "../../discord/port.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildEvent, buildMember, snowflake } from "../../testing/fixtures.ts";
import { ensureUsers } from "../members/store.ts";
import { claimPing, releasePing, transitionEvent } from "./store.ts";
import { pingMessage } from "./view.ts";

const host = buildMember();
const readable: ChannelAccess = {
  view: true,
  readHistory: true,
  send: true,
  startThreads: true,
  sendInThreads: true,
  embed: true,
  attach: true,
};

let database: TestDatabase;
let bot: TestApp;
let discord: FakeDiscord;
let channels = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord({ members: [host] });
  bot = await createTestApp({ db: database.db, discord });
  discord.data.channels[bot.app.config.channels.eventPing] = readable;
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

async function activeEvent(): Promise<number> {
  const { db } = database;
  const [user] = await ensureUsers(db, [host]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const [created] = await db
    .insert(event)
    .values(
      buildEvent(
        { hostUserId: user!.id, eventTierId: tier!.id },
        { state: "ACTIVE", startedAt: bot.clock.now() },
      ),
    )
    .returning({ id: event.id });
  await db.insert(eventChannel).values({
    eventSessionId: created!.id,
    channelId: snowflake(800_000 + ++channels),
    kind: "PARENT_VC",
    addedByUserId: user!.id,
  });
  return created!.id;
}

const ping = async (eventId: number) => {
  const row = await bot.app.actions.submit(
    "event.ping",
    { args: [String(eventId)], messageId: "1" },
    { source: "button", actorDiscordUserId: host.userId },
  );
  await bot.app.actions.drain();
  const [done] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, row!.id));
  return done!;
};

const pings = () =>
  discord.calls.filter(
    (call) =>
      call.method === "sendMessage" &&
      call.args[0] === bot.app.config.channels.eventPing,
  );

const sentAt = async (eventId: number) => {
  const [row] = await database.db
    .select({ at: event.eventPingSentAt })
    .from(event)
    .where(eq(event.id, eventId));
  return row!.at;
};

const limited = () =>
  discord.failNext(
    "sendMessage",
    new DiscordError("rate_limited", "429", { retryAfterMs: 1_000 }),
  );

test("the ping is claimed once; a second claim, from the same or another action, and a claim on an ended event are refused; releasing works only for the claim that was made", async () => {
  const eventId = await activeEvent();
  const drainClaim = 1;
  const before = database.db.statements();
  expect(await ping(eventId)).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: "Event Ping sent successfully." },
  });
  expect(database.db.statements() - before - drainClaim).toBe(14);
  expect(pings()).toHaveLength(1);
  expect(pings()[0]!.args[2]).toEqual({ nonce: `event-ping-${eventId}` });
  const claimedAt = await sentAt(eventId);
  expect(claimedAt).not.toBeNull();

  expect(await ping(eventId)).toMatchObject({
    status: "FAILED",
    report: {
      headline: expect.stringContaining("already sent or is being sent"),
    },
  });
  expect(pings()).toHaveLength(1);
  const later = new Date(claimedAt!.getTime() + 1_000);
  expect(await claimPing(database.db, eventId, later)).toBeUndefined();

  expect(await releasePing(database.db, eventId, later)).toBe(false);
  expect(await sentAt(eventId)).toEqual(claimedAt);
  expect(await releasePing(database.db, eventId, claimedAt!)).toBe(true);
  expect(await sentAt(eventId)).toBeNull();

  const change = {
    eventId,
    from: "ACTIVE",
    to: "ENDED_PENDING_REVIEW",
  } as const;
  await transitionEvent(database.db, change);
  expect(await claimPing(database.db, eventId, later)).toBeUndefined();
  expect(await sentAt(eventId)).toBeNull();
});

test("a send Discord refused releases the claim; after an unknown outcome the ping channel decides, unless it cannot be read", async () => {
  const refused = await activeEvent();
  discord.failNext("sendMessage", new DiscordError("permission"));
  expect(await ping(refused)).toMatchObject({ status: "FAILED" });
  expect(await sentAt(refused)).toBeNull();

  const missing = await activeEvent();
  discord.failNext("sendMessage", new DiscordError("unavailable"));
  expect(await ping(missing)).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("Event Ping works again") },
  });
  expect(await sentAt(missing)).toBeNull();

  const posted = await activeEvent();
  const [row] = await database.db
    .select({ name: event.name, channelId: eventChannel.channelId })
    .from(event)
    .innerJoin(eventChannel, eq(eventChannel.eventSessionId, event.id))
    .where(eq(event.id, posted));
  const { pingRoleId } = bot.app.config.events;
  discord.data.messages.push({
    messageId: snowflake(900_000 + posted),
    channelId: bot.app.config.channels.eventPing,
    message: pingMessage(pingRoleId, row!.name, row!.channelId),
  });
  discord.failNext("sendMessage", new DiscordError("unavailable"));
  expect(await ping(posted)).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: "Event Ping sent successfully." },
  });
  expect(await sentAt(posted)).not.toBeNull();

  const unreadable = await activeEvent();
  const pingChannel = bot.app.config.channels.eventPing;
  discord.data.channels[pingChannel] = { ...readable, readHistory: false };
  discord.failNext("sendMessage", new DiscordError("unavailable"));
  expect(await ping(unreadable)).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("Ping not confirmed") },
  });
  expect(await sentAt(unreadable)).not.toBeNull();
  discord.data.channels[pingChannel] = readable;
});

test("a rate-limited send is retried under the same claim and nonce, and released without sending once the event has ended", async () => {
  const eventId = await activeEvent();
  limited();
  const sentBefore = pings().length;
  expect(await ping(eventId)).toMatchObject({ status: "QUEUED" });
  const claimedAt = await sentAt(eventId);
  expect(claimedAt).not.toBeNull();
  bot.clock.advance(1_000);
  await bot.app.actions.drain();
  expect(
    pings()
      .slice(sentBefore)
      .map((call) => call.args[2]),
  ).toEqual([{ nonce: `event-ping-${eventId}` }]);
  expect(await sentAt(eventId)).toEqual(claimedAt);

  const ended = await activeEvent();
  limited();
  expect(await ping(ended)).toMatchObject({ status: "QUEUED" });
  const change = {
    eventId: ended,
    from: "ACTIVE",
    to: "ENDED_PENDING_REVIEW",
  } as const;
  await transitionEvent(database.db, change);
  const sentNow = pings().length;
  bot.clock.advance(1_000);
  await bot.app.actions.drain();
  const [row] = await database.db
    .select()
    .from(action)
    .where(eq(action.kind, "event.ping"))
    .orderBy(desc(action.id))
    .limit(1);
  expect(row).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("now, not Active") },
  });
  expect(pings()).toHaveLength(sentNow);
  expect(await sentAt(ended)).toBeNull();
});

test("a refused ping redraws the summary with Event Ping enabled", async () => {
  const eventId = await activeEvent();
  const before = discord.calls.length;
  discord.failNext("sendMessage", new DiscordError("permission"));
  expect(await ping(eventId)).toMatchObject({ status: "FAILED" });
  const id = customId("events:ping", eventId);
  const buttons = discord.calls
    .slice(before)
    .flatMap((call) => JSON.stringify(call.args).match(/\{[^{}]*\}/g) ?? [])
    .map((text) => z.record(z.string(), z.unknown()).parse(JSON.parse(text)))
    .filter((part) => part.custom_id === id);
  expect(buttons.at(-1)).toMatchObject({ disabled: false });
});
