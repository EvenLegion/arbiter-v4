import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { settableClock } from "../../clock.ts";
import {
  event,
  eventChannel,
  eventParticipantStat,
  eventTier,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import type { Member } from "../../discord/port.ts";
import { createTestApp, TEST_START, type TestApp } from "../../testing/app.ts";
import {
  buildEvent,
  buildMember,
  buildUser,
  snowflake,
} from "../../testing/fixtures.ts";
import { defineAction } from "../../actions/steps.ts";
import { actions as definitions } from "../index.ts";
import { ensureUsers } from "../members/store.ts";
import { replaceAccount } from "../replacement/store.ts";
import { createAttendance, type Attendance } from "./attendance.ts";
import { transitionEvent } from "./store.ts";
import { tickEvent } from "./tick.sql.ts";

const MINUTE = 60_000;

let database: TestDatabase;
let discord: FakeDiscord;
let attendanceOf: Attendance;
let first: TestApp;
let second: TestApp;
const clock = settableClock(TEST_START);
let channels = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord();
  attendanceOf = createAttendance({ discord, intervalSeconds: 60 });
  first = await createTestApp({ db: database.db, discord, clock });
  second = await createTestApp({ db: database.db, discord, clock });
});

afterEach(async () => {
  await database.db
    .update(event)
    .set({ state: "ENDED_PENDING_REVIEW" })
    .where(eq(event.state, "ACTIVE"));
});

afterAll(async () => {
  first.stop();
  second.stop();
  await database.drop();
});

async function activeEvent(parent: Member[], child: Member[] = []) {
  const { db } = database;
  const [host] = await ensureUsers(db, [buildMember()]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const now = clock.now();
  const [created] = await db
    .insert(event)
    .values(
      buildEvent(
        { hostUserId: host!.id, eventTierId: tier!.id },
        { state: "ACTIVE", startedAt: now, trackingLastTickAt: now },
      ),
    )
    .returning({ id: event.id });
  const ids = [1, 2].map(() => snowflake(600_000 + ++channels));
  const kinds = ["PARENT_VC", "CHILD_VC"] as const;
  await db.insert(eventChannel).values(
    kinds.map((kind, i) => ({
      eventSessionId: created!.id,
      channelId: ids[i]!,
      kind,
      addedByUserId: host!.id,
    })),
  );
  discord.data.voiceChannels.push(
    ...ids.map((id) => ({ id, name: id, parentId: null })),
  );
  discord.data.voice[ids[0]!] = parent;
  discord.data.voice[ids[1]!] = child;
  await Promise.all([first.tracker.reload(), second.tracker.reload()]);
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

async function tickStatements() {
  const before = database.db.statements();
  clock.advance(MINUTE);
  await first.tracker.check();
  return database.db.statements() - before;
}

const known = (...members: Member[]) => ensureUsers(database.db, members);

async function tickIfDue(eventId: number): Promise<void> {
  const { db } = database;
  const sample = await attendanceOf.sampleIfDue(db, eventId, clock.now());
  if (sample !== null) await attendanceOf.credit(db, sample);
}

const tickNow = (eventId: number, discordUserIds: string[]) =>
  tickEvent(database.db, {
    eventId,
    now: clock.now(),
    intervalSeconds: 60,
    channels: 2,
    discordUserIds,
  });

test("a second tick in the same interval credits nothing, whichever instance sends it", async () => {
  const alice = buildMember();
  await known(alice);
  const eventId = await activeEvent([alice]);
  clock.advance(MINUTE);
  await Promise.all([first.tracker.check(), second.tracker.check()]);
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 60 });
  clock.advance(MINUTE);
  const racing = await Promise.all([
    tickNow(eventId, [alice.userId]),
    tickNow(eventId, [alice.userId]),
  ]);
  expect(racing.filter((r) => r.applied)).toHaveLength(1);
  await Promise.all([second.tracker.check(), first.tracker.check()]);
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 120 });
  expect(await tracked(eventId)).toMatchObject({ seconds: 120 });
});

test("an event that is no longer ACTIVE credits nothing", async () => {
  const alice = buildMember();
  await known(alice);
  const eventId = await activeEvent([alice]);
  await database.db
    .update(event)
    .set({ state: "ENDED_PENDING_REVIEW" })
    .where(eq(event.id, eventId));
  clock.advance(MINUTE);
  const sample = { eventId, at: clock.now(), channels: 2, present: [alice] };
  expect(await attendanceOf.credit(database.db, sample)).toMatchObject({
    applied: false,
    active: false,
  });
  expect(await attendance(eventId)).toEqual({});
  expect(await tracked(eventId)).toMatchObject({ seconds: 0 });
});

test("a tick is 1 statement, 2 when unseen members appear", async () => {
  const [alice, bob] = [buildMember(), buildMember()];
  const eventId = await activeEvent([alice]);
  expect(await tickStatements()).toBe(2);
  expect(await tickStatements()).toBe(1);
  discord.data.voice[Object.keys(discord.data.voice).at(-1)!] = [bob];
  expect(await tickStatements()).toBe(2);
  expect(await tickStatements()).toBe(1);
  expect(await attendance(eventId)).toEqual({
    [alice.userId]: 240,
    [bob.userId]: 120,
  });
});

test("after three minutes with no ticks, the next tick credits one interval and trackedSeconds is short by the gap", async () => {
  const alice = buildMember();
  await known(alice);
  const start = clock.now().getTime();
  const eventId = await activeEvent([alice]);
  clock.set(new Date(start + 3 * MINUTE + 5_000));
  await tickIfDue(eventId);
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 60 });
  expect(await tracked(eventId)).toEqual({
    seconds: 60,
    last: new Date(start + 3 * MINUTE),
  });
  clock.set(new Date(start + 4 * MINUTE - 1));
  await tickIfDue(eventId);
  clock.set(new Date(start + 4 * MINUTE));
  await tickIfDue(eventId);
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 120 });
  expect(await tracked(eventId)).toMatchObject({ seconds: 120 });
});

test("while the gateway is down, no tick credits anyone and the time stays unobserved", async () => {
  const alice = buildMember();
  await known(alice);
  const eventId = await activeEvent([alice]);
  discord.data.gatewayReady = false;
  clock.advance(MINUTE);
  await first.tracker.check();
  discord.data.gatewayReady = true;
  expect(await attendance(eventId)).toEqual({});
  expect(await tracked(eventId)).toMatchObject({ seconds: 0 });
});

test("an instance with a stale channel list credits nothing, reloads, and the next tick credits the new channel", async () => {
  const [alice, bob] = [buildMember(), buildMember()];
  await known(alice, bob);
  const eventId = await activeEvent([alice]);
  const [host] = await database.db
    .select({ id: event.hostUserId })
    .from(event)
    .where(eq(event.id, eventId));
  const added = snowflake(600_000 + ++channels);
  await database.db.insert(eventChannel).values({
    eventSessionId: eventId,
    channelId: added,
    kind: "CHILD_VC",
    addedByUserId: host!.id,
  });
  discord.data.voiceChannels.push({ id: added, name: added, parentId: null });
  discord.data.voice[added] = [bob];
  await first.tracker.reload();
  clock.advance(MINUTE);
  await second.tracker.check();
  expect(await attendance(eventId)).toEqual({});
  await second.tracker.check();
  expect(await attendance(eventId)).toEqual({
    [alice.userId]: 60,
    [bob.userId]: 60,
  });
});

test("an event is tracked from its start commit, while the rest of the start action is still running", async () => {
  const alice = buildMember();
  await known(alice);
  const eventId = await activeEvent([alice]);
  await database.db
    .update(event)
    .set({ state: "DRAFT", startedAt: null, trackingLastTickAt: null })
    .where(eq(event.id, eventId));
  const reached = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const slowStart = defineAction({
    kind: "event.test-slow-start",
    input: z.object({}),
    async run(ctx) {
      await ctx.commit("start", async (tx) => {
        const now = ctx.clock.now();
        await transitionEvent(tx, {
          eventId,
          from: "DRAFT",
          to: "ACTIVE",
          set: { startedAt: now, trackingLastTickAt: now },
        });
      });
      await ctx.step("summary", async () => {
        reached.resolve();
        await gate.promise;
      });
    },
  });
  const third = await createTestApp({
    db: database.db,
    discord,
    clock,
    actions: [...definitions, slowStart],
  });
  third.tracker.start();
  await third.app.actions.submit(slowStart.kind, {}, { source: "system" });
  await reached.promise;
  await third.tracker.stop();
  for (const _ of [1, 2]) {
    clock.advance(MINUTE);
    await third.tracker.check();
  }
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 120 });
  gate.resolve();
  await third.app.actions.drain();
  third.stop();
});

async function untilWaitingOnLock(): Promise<void> {
  const { rows } = await database.db.execute(sql`
    select 1 from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`);
  if (rows.length === 0) await untilWaitingOnLock();
}

test("a tick racing an account replacement credits the account it was merged into, also through an earlier merge", async () => {
  const [old, next] = [buildMember(), buildMember()];
  const users = await known(old, next);
  const from = users.find((u) => u.discordUserId === old.userId)!.id;
  const id = "00000000-0000-0000-0000-000000000000";
  const earlier = buildUser({ id, mergedIntoUserId: from });
  await database.db.insert(user).values(earlier);
  const eventId = await activeEvent([old]);
  clock.advance(MINUTE);
  const pair = { oldDiscordUserId: old.userId, newDiscordUserId: next.userId };
  let tick: ReturnType<typeof tickEvent> | undefined;
  await database.db.transaction(async (tx) => {
    await replaceAccount(tx, pair, clock.now());
    tick = tickNow(eventId, [old.userId, earlier.discordUserId]);
    await untilWaitingOnLock();
  });
  expect(await tick).toMatchObject({ applied: true });
  expect(await attendance(eventId)).toEqual({ [next.userId]: 60 });
});

test("End pressed just after an interval boundary still credits that interval", async () => {
  const alice = buildMember();
  await known(alice);
  const eventId = await activeEvent([alice]);
  clock.advance(MINUTE + 2_000);
  await first.app.actions.submit(
    "event.end",
    { args: [String(eventId)], messageId: "1" },
    { source: "button", actorDiscordUserId: alice.userId },
  );
  await first.app.actions.drain();
  expect(await attendance(eventId)).toEqual({ [alice.userId]: 60 });
  expect(await tracked(eventId)).toMatchObject({ seconds: 60 });
});
