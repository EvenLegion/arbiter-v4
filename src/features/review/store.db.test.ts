import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  action,
  event,
  eventChannel,
  eventMessage,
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
import { NOT_IMPORTED, reviewFooter } from "./view.ts";
import {
  endEvent,
  markReviewReady,
  meritRecipients,
  REPAIR_WINDOW_MS,
  unreadyReviews,
} from "./store.ts";

const MINUTE = 60_000;
const host = buildMember();
let database: TestDatabase;
let bot: TestApp;
const FORM = "https://forms.example/f?usp=pp_url&entry.1={event}";

beforeAll(async () => {
  database = await createTestDatabase();
  const discord = new FakeDiscord({ members: [host] });
  const env = { EVENT_FEEDBACK_FORM_URL: FORM };
  bot = await createTestApp({ db: database.db, discord, env });
});

const parentOf = (eventId: number) => snowflake(610_000 + eventId);

const calls = (method: string, from = 0) =>
  bot.discord.calls.slice(from).filter((call) => call.method === method);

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
    channelId: parentOf(id),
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
  const sent = bot.discord.calls.length;
  const first = { status: "SUCCEEDED", statements: 19 };
  expect(await end(eventId)).toMatchObject(first);
  const feedback = calls("sendMessage", sent).filter((call) =>
    JSON.stringify(call.args).includes("forms.example"),
  );
  expect(feedback.map((call) => call.args[0])).toEqual([parentOf(eventId)]);
  expect(feedback[0]!.args[1]).toMatchObject({
    content: expect.stringContaining("entry.1=Op%20"),
    allowed_mentions: { parse: [] },
  });
  expect(calls("renameChannel", sent).map((c) => c.args[0])).toEqual([
    parentOf(eventId),
  ]);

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

test("End leaves the voice channel's name alone once another event has reserved it", async () => {
  const now = bot.clock.now();
  const ended = { state: "ACTIVE", startedAt: now } as const;
  const eventId = await eventWith(ended, []);
  const next = await eventWith({ state: "DRAFT" }, []);
  const [owner] = await database.db
    .select({ id: event.hostUserId })
    .from(event)
    .where(eq(event.id, next));
  await database.db.insert(eventChannel).values({
    eventSessionId: next,
    channelId: parentOf(eventId),
    kind: "CHILD_VC",
    addedByUserId: owner!.id,
  });
  const sent = bot.discord.calls.length;
  expect(await end(eventId)).toMatchObject({ status: "SUCCEEDED" });
  expect(calls("renameChannel", sent)).toEqual([]);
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

test("review.ready on an event v3 ended inserts missing default decisions, keeps existing ones, sets reviewReadyAt, and changes nothing when run or recorded twice, even after a failed run", async () => {
  const endedAt = new Date(bot.clock.now().getTime() - 5 * MINUTE);
  const startedAt = new Date(endedAt.getTime() - 120 * MINUTE);
  const eventId = await eventWith(
    { state: "ENDED_PENDING_REVIEW", startedAt, endedAt },
    [[1800], [1799], [600, "MERIT"]],
  );
  const [stored] = await database.db
    .select({ threadId: event.threadId })
    .from(event)
    .where(eq(event.id, eventId));
  const posted = snowflake(620_000 + eventId);
  await database.db.insert(eventMessage).values({
    eventSessionId: eventId,
    kind: "REVIEW",
    channelId: stored!.threadId,
    messageId: posted,
  });
  const key = `review-ready:${eventId}`;
  await database.db.insert(action).values({
    kind: "review.ready",
    status: "FAILED",
    payload: { eventId },
    source: "system",
    singletonKey: key,
    dedupeKey: key,
  });
  const sent = bot.discord.calls.length;
  await bot.readyReviews();
  await bot.readyReviews();
  await bot.app.actions.drain();

  const recorded = await database.db
    .select({ status: action.status })
    .from(action)
    .where(eq(action.singletonKey, key))
    .orderBy(asc(action.id));
  expect(recorded).toEqual([{ status: "FAILED" }, { status: "SUCCEEDED" }]);
  const inThread = (c: { args: readonly unknown[] }) =>
    c.args[0] === stored!.threadId;
  expect(calls("sendMessage", sent).filter(inThread)).toEqual([]);
  expect(calls("editMessage", sent).map((c) => c.args[1])).toContain(posted);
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

test("review.ready on an event v4 never tracked and v3 left without attendance warns in the review", async () => {
  const endedAt = bot.clock.now();
  const startedAt = new Date(endedAt.getTime() - 60 * MINUTE);
  const eventId = await eventWith(
    { state: "ENDED_PENDING_REVIEW", startedAt, endedAt },
    [],
  );
  const sent = bot.discord.calls.length;
  await bot.readyReviews();
  await bot.app.actions.drain();
  const posted = calls("sendMessage", sent)
    .map((c) => JSON.stringify(c.args[1]))
    .find((text) => text.includes(reviewFooter(eventId)));
  expect(posted).toContain(NOT_IMPORTED);
});

test("startup posts the review message of an ended event that has none", async () => {
  const endedAt = bot.clock.now();
  const stuck = {
    state: "ENDED_PENDING_REVIEW",
    startedAt: new Date(endedAt.getTime() - 60 * MINUTE),
    endedAt,
    reviewReadyAt: endedAt,
  } as const;
  const eventId = await eventWith(stuck, [[600]]);
  expect(await unreadyReviews(database.db, bot.clock.now())).toContain(eventId);
  const later = new Date(endedAt.getTime() + REPAIR_WINDOW_MS + 1);
  expect(await unreadyReviews(database.db, later)).not.toContain(eventId);

  await bot.readyReviews();
  await bot.app.actions.drain();

  const posted = await database.db
    .select({ kind: eventMessage.kind })
    .from(eventMessage)
    .where(eq(eventMessage.eventSessionId, eventId));
  expect(posted).toEqual([{ kind: "REVIEW" }]);
  expect(await unreadyReviews(database.db, bot.clock.now())).not.toContain(
    eventId,
  );
});

test("medal recipients are the Merit decisions that have attendance, as finalize awards", async () => {
  const eventId = await eventWith({ state: "ENDED_PENDING_REVIEW" }, [
    [1800, "MERIT"],
  ]);
  const orphan = buildMember();
  const [unmatched] = await ensureUsers(database.db, [orphan]);
  await database.db.insert(decision).values({
    eventSessionId: eventId,
    targetUserId: unmatched!.id,
    decision: "MERIT",
  });
  const recipients = await meritRecipients(database.db, eventId);
  expect(recipients).toHaveLength(1);
  expect(recipients).not.toContain(orphan.userId);
});
