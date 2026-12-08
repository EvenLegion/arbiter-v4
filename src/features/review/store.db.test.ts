import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  action,
  event,
  eventChannel,
  eventParticipantStat as stat,
  eventReviewDecision as decision,
  eventTier,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import {
  buildEvent,
  buildMember,
  snowflake,
  type NewEvent,
} from "../../testing/fixtures.ts";
import { ensureUsers } from "../members/store.ts";
import { endEvent, markReviewReady } from "./store.ts";

const MINUTE = 60_000;
const host = buildMember();
let database: TestDatabase;
let bot: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  const discord = new FakeDiscord({ members: [host] });
  bot = await createTestApp({ db: database.db, discord });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

type Seed = readonly [seconds: number, decided?: "MERIT" | "NO_MERIT"];

async function eventWith(overrides: Partial<NewEvent>, seeds: Seed[]) {
  const { db } = database;
  const members = seeds.map(() => buildMember());
  const [owner, ...users] = await ensureUsers(db, [host, ...members]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const ids = { hostUserId: owner!.id, eventTierId: tier!.id };
  const [created] = await db
    .insert(event)
    .values(buildEvent(ids, overrides))
    .returning({ id: event.id });
  const id = created!.id;
  await db.insert(eventChannel).values({
    eventSessionId: id,
    channelId: snowflake(610_000 + id),
    kind: "PARENT_VC",
    addedByUserId: owner!.id,
  });
  for (const [i, [attendedSeconds, decided]] of seeds.entries()) {
    const [userId, eventSessionId] = [users[i]!.id, id];
    await db.insert(stat).values({ eventSessionId, userId, attendedSeconds });
    if (decided === undefined) continue;
    const row = { eventSessionId, targetUserId: userId, decision: decided };
    await db.insert(decision).values(row);
  }
  return id;
}

async function review(eventId: number) {
  const { db } = database;
  const [row] = await db
    .select({
      state: event.state,
      endedAt: event.endedAt,
      readyAt: event.reviewReadyAt,
    })
    .from(event)
    .where(eq(event.id, eventId));
  const stats = await db
    .select({ seconds: stat.attendedSeconds, decision: decision.decision })
    .from(stat)
    .leftJoin(
      decision,
      and(
        eq(decision.eventSessionId, stat.eventSessionId),
        eq(decision.targetUserId, stat.userId),
      ),
    )
    .where(eq(stat.eventSessionId, eventId))
    .orderBy(asc(stat.id));
  return { ...row!, stats };
}

async function end(eventId: number) {
  const before = database.db.statements();
  const row = await bot.app.actions.submit(
    "event.end",
    { args: [String(eventId)], messageId: "1" },
    { source: "button", actorDiscordUserId: host.userId },
  );
  await bot.app.actions.drain();
  const statements = database.db.statements() - before;
  const [done] = await database.db
    .select({ status: action.status, report: action.report })
    .from(action)
    .where(eq(action.id, row!.id));
  return { ...done!, statements };
}

test("the end transaction caps stats at the duration, gives every stat a decision, keeps existing ones, and running it twice changes nothing", async () => {
  const startedAt = new Date(bot.clock.now().getTime() - 30 * MINUTE);
  const eventId = await eventWith(
    { state: "ACTIVE", startedAt, trackingLastTickAt: startedAt },
    [[2400], [900], [899], [1800, "NO_MERIT"]],
  );
  const first = { status: "SUCCEEDED", statements: 18 };
  expect(await end(eventId)).toMatchObject(first);

  const ended = await review(eventId);
  const now = bot.clock.now();
  expect(ended).toEqual({
    state: "ENDED_PENDING_REVIEW",
    endedAt: now,
    readyAt: now,
    stats: [
      { seconds: 1800, decision: "MERIT" },
      { seconds: 900, decision: "MERIT" },
      { seconds: 899, decision: "NO_MERIT" },
      { seconds: 1800, decision: "NO_MERIT" },
    ],
  });

  bot.clock.advance(MINUTE);
  const again = await database.db.transaction((tx) =>
    endEvent(tx, eventId, bot.clock.now()),
  );
  expect(again).toBeUndefined();
  expect(await end(eventId)).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("no longer in Active state") },
  });
  expect(await review(eventId)).toEqual(ended);
});

test("an event nobody attended is ready", async () => {
  const now = bot.clock.now();
  const eventId = await eventWith(
    { state: "ACTIVE", startedAt: now, trackingLastTickAt: now },
    [],
  );
  await database.db.transaction((tx) => endEvent(tx, eventId, now));
  expect(await review(eventId)).toMatchObject({ readyAt: now, stats: [] });
});

test("review.ready on an event v3 ended inserts missing default decisions, keeps existing ones, sets reviewReadyAt, and changes nothing when run or recorded twice", async () => {
  const endedAt = new Date(bot.clock.now().getTime() - 5 * MINUTE);
  const startedAt = new Date(endedAt.getTime() - 120 * MINUTE);
  const eventId = await eventWith(
    { state: "ENDED_PENDING_REVIEW", startedAt, endedAt },
    [[1800], [1799], [600, "MERIT"]],
  );
  await bot.readyReviews();
  await bot.readyReviews();
  await bot.app.actions.drain();

  const recorded = await database.db
    .select({ status: action.status })
    .from(action)
    .where(eq(action.dedupeKey, `review-ready:${eventId}`));
  expect(recorded).toEqual([{ status: "SUCCEEDED" }]);
  const ready = await review(eventId);
  expect(ready).toEqual({
    state: "ENDED_PENDING_REVIEW",
    endedAt,
    readyAt: bot.clock.now(),
    stats: [
      { seconds: 1800, decision: "MERIT" },
      { seconds: 1799, decision: "NO_MERIT" },
      { seconds: 600, decision: "MERIT" },
    ],
  });

  bot.clock.advance(MINUTE);
  const rerun = await database.db.transaction((tx) =>
    markReviewReady(tx, eventId, bot.clock.now()),
  );
  expect(rerun).toBe(false);
  expect(await review(eventId)).toEqual(ready);
});
