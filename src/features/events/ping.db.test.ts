import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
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
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildEvent, buildMember, snowflake } from "../../testing/fixtures.ts";
import { ensureUsers } from "../members/store.ts";
import { claimPing, releasePing, transitionEvent } from "./store.ts";

const host = buildMember();

let database: TestDatabase;
let bot: TestApp;
let discord: FakeDiscord;
let channels = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord({ members: [host] });
  bot = await createTestApp({ db: database.db, discord });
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

test("the ping is claimed once; a second claim, from the same or another action, and a claim on an ended event are refused; releasing works only for the claim that was made", async () => {
  const eventId = await activeEvent();
  const drainClaim = 1;
  const before = database.db.statements();
  expect(await ping(eventId)).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: "Event Ping sent successfully." },
  });
  expect(database.db.statements() - before - drainClaim).toBe(13);
  expect(pings()).toHaveLength(1);
  expect(pings()[0]!.args[2]).toEqual({ nonce: `event-ping-${eventId}` });
  const claimedAt = await sentAt(eventId);
  expect(claimedAt).not.toBeNull();

  expect(await ping(eventId)).toMatchObject({
    status: "FAILED",
    report: { headline: "This event has already sent its Event Ping." },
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

test("a send Discord refused releases the claim; an unknown outcome keeps it", async () => {
  const refused = await activeEvent();
  discord.failNext("sendMessage", new DiscordError("permission"));
  expect(await ping(refused)).toMatchObject({ status: "FAILED" });
  expect(await sentAt(refused)).toBeNull();

  const unknown = await activeEvent();
  discord.failNext("sendMessage", new DiscordError("unavailable"));
  expect(await ping(unknown)).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("could not confirm") },
  });
  expect(await sentAt(unknown)).not.toBeNull();
});
