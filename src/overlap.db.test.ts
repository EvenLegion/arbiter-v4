import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { defineAction } from "./actions/steps.ts";
import { settableClock, type SettableClock } from "./clock.ts";
import {
  action,
  event,
  eventChannel,
  eventParticipantStat,
  eventTier,
  user,
} from "./db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./db/testing/test-database.ts";
import { FakeDiscord } from "./discord/fake.ts";
import type { Member } from "./discord/port.ts";
import { actions as definitions } from "./features/index.ts";
import { eventStart } from "./features/events/actions.ts";
import { CHECK_MS, STARTUP_RELOAD_MS } from "./features/events/tracker.ts";
import { ensureUsers } from "./features/members/store.ts";
import { FLUSH_RESULTS } from "./actions/items.ts";
import { createTestApp, TEST_START, type TestApp } from "./testing/app.ts";
import { buildEvent, buildMember, snowflake } from "./testing/fixtures.ts";

const SECOND = 1_000;
const INTERVAL = 60;

const gate = {
  key: "",
  arrived: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
};

const plan = z.array(z.object({ key: z.string(), label: z.string() }));
const planOf = (size: number) =>
  Array.from({ length: size }, (_, index) => ({
    key: snowflake(700_000 + index),
    label: `<@${snowflake(700_000 + index)}>`,
  }));

const roles = defineAction({
  kind: "overlap.roles",
  bulk: true,
  input: z.object({ count: z.number() }),
  singletonKey: () => "overlap.roles",
  async run(ctx, input) {
    const members = await ctx.step("plan", async () => planOf(input.count), {
      result: plan,
    });
    await ctx.forEachItem(
      "roles",
      members,
      async ({ key }) => {
        if (key === gate.key) {
          gate.arrived.resolve();
          await gate.release.promise;
        }
        await ctx.discord.addRole(key, "900", "overlap");
      },
      { label: "Roles" },
    );
  },
});

let database: TestDatabase;
const bots: TestApp[] = [];
let channels = 0;

const instance = async (clock: SettableClock, discord = new FakeDiscord()) => {
  const bot = await createTestApp({
    db: database.db,
    clock,
    discord,
    actions: [...definitions, roles],
  });
  bots.push(bot);
  return bot;
};

const added = (bot: TestApp) =>
  bot.discord.calls
    .filter((call) => call.method === "addRole")
    .map((call) => call.args[0]);

const stopTracker = async (bot: TestApp) => {
  await bot.tracker.stop();
  bot.stop();
};

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  for (const bot of bots.splice(0)) await stopTracker(bot);
  await database.db
    .update(event)
    .set({ state: "ENDED_PENDING_REVIEW" })
    .where(eq(event.state, "ACTIVE"));
});

afterAll(async () => {
  await database.drop();
});

async function voiceEvent(discord: FakeDiscord, present: Member[]) {
  const { db } = database;
  await ensureUsers(db, present);
  const [host] = await ensureUsers(db, [buildMember()]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const [created] = await db
    .insert(event)
    .values(buildEvent({ hostUserId: host!.id, eventTierId: tier!.id }))
    .returning({ id: event.id });
  const channelId = snowflake(800_000 + ++channels);
  await db.insert(eventChannel).values({
    eventSessionId: created!.id,
    channelId,
    kind: "PARENT_VC",
    addedByUserId: host!.id,
  });
  discord.data.voiceChannels.push({
    id: channelId,
    name: "op",
    parentId: null,
  });
  discord.data.voice[channelId] = present;
  return created!.id;
}

async function attendance(eventId: number) {
  const rows = await database.db
    .select({
      discordUserId: user.discordUserId,
      seconds: eventParticipantStat.attendedSeconds,
    })
    .from(eventParticipantStat)
    .innerJoin(user, eq(user.id, eventParticipantStat.userId))
    .where(eq(eventParticipantStat.eventSessionId, eventId));
  return Object.fromEntries(rows.map((r) => [r.discordUserId, r.seconds]));
}

async function tracked(eventId: number) {
  const [row] = await database.db
    .select({ seconds: event.trackedSeconds, last: event.trackingLastTickAt })
    .from(event)
    .where(eq(event.id, eventId));
  return row!;
}

const credited = (members: Member[], intervals: number) =>
  Object.fromEntries(members.map((m) => [m.userId, intervals * INTERVAL]));

test("a bulk action claimed by the first instance is handed back when it stops and finished by the second, each item done once", async () => {
  const clock = settableClock(TEST_START);
  const [first, second] = [await instance(clock), await instance(clock)];
  gate.key = planOf(100)[59]!.key;
  gate.arrived = Promise.withResolvers<void>();
  gate.release = Promise.withResolvers<void>();

  const { db } = database;
  const before = db.statements();
  const row = await first.app.actions.submit(
    roles.kind,
    { count: 100 },
    { source: "system" },
  );
  await gate.arrived.promise;
  const stopping = first.app.actions.stop();
  gate.release.resolve();
  await stopping;
  const byFirst = db.statements() - before;
  const load = async () => {
    const [found] = await db
      .select()
      .from(action)
      .where(eq(action.id, row!.id));
    return found;
  };
  expect(await load()).toMatchObject({
    status: "QUEUED",
    attempts: 0,
    workerId: null,
  });

  const resumed = db.statements();
  await second.app.actions.drain();
  const bySecond = db.statements() - resumed;

  expect(added(first)).toEqual(planOf(60).map((m) => m.key));
  expect(added(second)).toEqual(
    planOf(100)
      .slice(60)
      .map((m) => m.key),
  );
  expect(await load()).toMatchObject({
    status: "SUCCEEDED",
    progress: { total: 100, done: 100 },
  });
  const [record, savePlan, insertItems, finish, claimInDrain] = [1, 1, 1, 1, 1];
  const flushes = 2 * Math.ceil(100 / FLUSH_RESULTS);
  const oneRun =
    record + savePlan + insertItems + flushes + finish + claimInDrain;
  const [flushOnStop, handBack, claim, reloadItems] = [2, 1, 1, 2];
  expect(byFirst + bySecond).toBeLessThanOrEqual(
    oneRun + flushOnStop + handBack + claim + reloadItems,
  );
});

test("with both instances ticking an active event while one starts and the other stops, every interval is credited once", async () => {
  const discord = new FakeDiscord();
  const older = settableClock(TEST_START);
  const newer = settableClock(new Date(TEST_START.getTime() + 2 * SECOND));
  const members = [buildMember(), buildMember()];
  const eventId = await voiceEvent(discord, members);
  await database.db
    .update(event)
    .set({
      state: "ACTIVE",
      startedAt: older.now(),
      trackingLastTickAt: older.now(),
    })
    .where(eq(event.id, eventId));
  const first = await instance(older, discord);
  await first.tracker.reload();

  let second: TestApp | undefined;
  let firstRunning = true;
  const end = 10 * INTERVAL * SECOND;
  for (let elapsed = CHECK_MS; elapsed <= end; elapsed += CHECK_MS) {
    older.advance(CHECK_MS);
    newer.advance(CHECK_MS);
    if (elapsed === 150 * SECOND) {
      second = await instance(newer, discord);
      await second.tracker.reload();
    }
    if (elapsed === 250 * SECOND) {
      await stopTracker(first);
      firstRunning = false;
    }
    const running = [firstRunning ? first : undefined, second].filter(
      (bot) => bot !== undefined,
    );
    const order = elapsed % 120_000 === 0 ? running.toReversed() : running;
    await Promise.all(order.map((bot) => bot.tracker.check()));
  }

  expect(await attendance(eventId)).toEqual(credited(members, 10));
  expect(await tracked(eventId)).toEqual({
    seconds: 10 * INTERVAL,
    last: new Date(TEST_START.getTime() + end),
  });
});

test("a member join recorded by both instances stores one action and sends one welcome", async () => {
  const clock = settableClock(TEST_START);
  const [first, second] = [await instance(clock), await instance(clock)];
  const member = buildMember();
  const joined = {
    type: "memberJoined",
    member,
    guildName: "Even Legion",
    joinedAt: new Date(TEST_START.getTime() - SECOND),
  } as const;

  await Promise.all([first.memberEvent(joined), second.memberEvent(joined)]);
  await Promise.all([first.app.actions.drain(), second.app.actions.drain()]);

  const dedupeKey = `join:${member.userId}:${joined.joinedAt.getTime()}`;
  const rows = await database.db
    .select({ status: action.status })
    .from(action)
    .where(
      and(eq(action.kind, "member.joined"), eq(action.dedupeKey, dedupeKey)),
    );
  expect(rows).toHaveLength(1);
  const welcomes = [first, second].flatMap((bot) =>
    bot.discord.calls.filter((call) => call.method === "sendMessage"),
  );
  expect(welcomes).toHaveLength(1);
});

test("an event started by the first instance after the second loaded its list is ticked by the second once the first stops, with no interval lost", async () => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const members = [buildMember(), buildMember()];
  const eventId = await voiceEvent(discord, members);
  const [first, second] = [
    await instance(clock, discord),
    await instance(clock, discord),
  ];
  await second.tracker.reload();
  const loadedAt = clock.now().getTime();

  clock.advance(SECOND);
  const startedAt = clock.now();
  const [host] = await database.db
    .select({ discordUserId: user.discordUserId })
    .from(user)
    .innerJoin(event, eq(event.hostUserId, user.id))
    .where(eq(event.id, eventId));
  await first.app.actions.submit(
    eventStart.kind,
    { args: [String(eventId)], messageId: snowflake(1) },
    { source: "button", actorDiscordUserId: host!.discordUserId },
  );
  await first.app.actions.drain();
  await first.tracker.reload();
  expect(await tracked(eventId)).toEqual({ seconds: 0, last: startedAt });

  const started = startedAt.getTime();
  const stopAt = started + (INTERVAL + 30) * SECOND;
  const end = started + 5 * INTERVAL * SECOND + CHECK_MS;
  let firstRunning = true;
  while (clock.now().getTime() < end) {
    clock.advance(SECOND);
    const now = clock.now().getTime();
    if (firstRunning && now >= stopAt) {
      await stopTracker(first);
      firstRunning = false;
    }
    const age = now - loadedAt;
    if (age % STARTUP_RELOAD_MS === 0) await second.tracker.reload();
    if (firstRunning && (now - started) % CHECK_MS === 0) {
      await first.tracker.check();
    }
    if (age % CHECK_MS === 0) await second.tracker.check();
  }

  expect(await attendance(eventId)).toEqual(credited(members, 5));
  expect(await tracked(eventId)).toMatchObject({ seconds: 5 * INTERVAL });
});
