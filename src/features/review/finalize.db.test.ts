import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MAX_ATTEMPTS } from "../../actions/errors.ts";

import { z } from "zod";
import { defineAction } from "../../actions/steps.ts";
import { badgeRoleEnvName } from "../../config.ts";
import {
  action,
  actionItem,
  event,
  eventMessage,
  eventParticipantStat as stat,
  eventReviewDecision as decision,
  eventTier,
  merit,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError, type Member } from "../../discord/port.ts";
import { createTestApp, TEST_START, type TestApp } from "../../testing/app.ts";
import { buildEvent, buildMember, snowflake } from "../../testing/fixtures.ts";
import { actions as definitions } from "../index.ts";
import { ensureUsers } from "../members/store.ts";
import { TIERS } from "../rank/policy.ts";
import { finalizeReview } from "./finalize-store.ts";
import { setDecision } from "./store.ts";
import type { Tx } from "../../actions/store.ts";

const MINUTE = 60_000;
const FERRUM_I = snowflake(8_001);
const FERRUM_II = snowflake(8_002);
let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

async function botWith(members: readonly Member[]): Promise<TestApp> {
  return createTestApp({
    db: database.db,
    discord: new FakeDiscord({ members: [...members] }),
    env: {
      [badgeRoleEnvName(TIERS[0]!)]: FERRUM_I,
      [badgeRoleEnvName(TIERS[1]!)]: FERRUM_II,
    },
  });
}

async function review(host: Member, attendees: Member[], tier = "TIER_1") {
  const { db } = database;
  const [owner, ...users] = await ensureUsers(db, [host, ...attendees]);
  const [found] = await db
    .select({ id: eventTier.id })
    .from(eventTier)
    .where(eq(eventTier.code, tier));
  const startedAt = new Date(TEST_START.getTime() - 60 * MINUTE);
  const ids = { hostUserId: owner!.id, eventTierId: found!.id };
  const ready = {
    state: "ENDED_PENDING_REVIEW",
    startedAt,
    endedAt: TEST_START,
    reviewReadyAt: TEST_START,
  } as const;
  const [created] = await db
    .insert(event)
    .values(buildEvent(ids, ready))
    .returning({ id: event.id, threadId: event.threadId });
  const eventId = created!.id;
  const userIds = users.map((u) => u.id);
  const rows = userIds.map((userId) => ({ eventSessionId: eventId, userId }));
  await db
    .insert(stat)
    .values(rows.map((r) => ({ ...r, attendedSeconds: 3600 })));
  const merits = rows.map((r) => ({ ...r, targetUserId: r.userId }));
  await db
    .insert(decision)
    .values(merits.map((r) => ({ ...r, decision: "MERIT" as const })));
  await db.insert(eventMessage).values(
    (["TRACKING_SUMMARY", "REVIEW"] as const).map((kind, n) => ({
      eventSessionId: eventId,
      kind,
      channelId: created!.threadId,
      messageId: snowflake(640_000 + eventId * 2 + n),
    })),
  );
  return { eventId, hostUserId: owner!.id, userIds };
}

async function finalize(
  bot: TestApp,
  eventId: number,
  mode: "with" | "without",
  actor: Member,
) {
  const row = await bot.app.actions.submit(
    "event.finalize",
    { args: [String(eventId), mode], messageId: "1" },
    { source: "button", actorDiscordUserId: actor.userId },
  );
  await bot.app.actions.drain();
  return row!.id;
}

async function stored(id: number) {
  const [row] = await database.db
    .select({ status: action.status, report: action.report })
    .from(action)
    .where(eq(action.id, id));
  return row!;
}

const awardsOf = (eventId: number) =>
  database.db
    .select({
      discordUserId: user.discordUserId,
      points: merit.points,
      source: merit.source,
      reason: merit.reason,
      retryKey: merit.retryKey,
    })
    .from(merit)
    .innerJoin(user, eq(user.id, merit.userId))
    .where(eq(merit.eventSessionId, eventId));

async function stateOf(eventId: number) {
  const [row] = await database.db
    .select({ state: event.state })
    .from(event)
    .where(eq(event.id, eventId));
  return row?.state;
}

const sorted = (ids: readonly unknown[]) =>
  ids.map(String).toSorted((a, b) => a.localeCompare(b));

const promotionDms = (bot: TestApp) =>
  bot.discord.calls.filter(
    (call) =>
      call.method === "sendDm" &&
      !JSON.stringify(call.args[2]).includes(":report"),
  );

test("100 attendees and a host are 101 awards from one insert, and the whole action stays within 45 statements", async () => {
  const host = buildMember();
  const attendees = Array.from({ length: 100 }, () => buildMember());
  const bot = await botWith([host, ...attendees]);
  const { eventId } = await review(host, attendees);

  const before = database.db.statements();
  const id = await finalize(bot, eventId, "with", host);
  const claimInDrain = 1;
  const statements = database.db.statements() - before - claimInDrain;
  bot.stop();

  expect(await stored(id)).toMatchObject({ status: "SUCCEEDED" });
  expect(statements).toBeLessThanOrEqual(45);
  const awards = await awardsOf(eventId);
  expect(awards).toHaveLength(101);
  expect(awards.filter((a) => a.source === "ATTENDANCE")).toHaveLength(100);
  expect(awards.find((a) => a.source === "HOST")).toEqual({
    discordUserId: host.userId,
    points: 2,
    source: "HOST",
    reason: "Awarded for hosting",
    retryKey: `event:${eventId}:host`,
  });
  expect(promotionDms(bot)).toHaveLength(101);
  expect(
    bot.discord.data.members.find((m) => m.userId === host.userId)?.roleIds,
  ).toEqual([FERRUM_II]);
  expect(
    bot.discord.data.members.filter((m) => m.roleIds.includes(FERRUM_I)),
  ).toHaveLength(100);
  expect(await stateOf(eventId)).toBe("FINALIZED_WITH_MERITS");
});

test("a crash after the commit resumes the same action without writing an award twice, and a second submit is refused", async () => {
  const host = buildMember();
  const stays = [buildMember(), buildMember()];
  const left = buildMember();
  const bot = await botWith([host, ...stays]);
  const { eventId } = await review(host, [...stays, left]);

  bot.discord.failNext("listMembers", new DiscordError("unavailable"));
  const id = await finalize(bot, eventId, "with", host);
  expect(await stored(id)).toMatchObject({ status: "QUEUED" });
  expect(await awardsOf(eventId)).toHaveLength(4);
  expect(promotionDms(bot)).toHaveLength(0);

  bot.clock.advance(5_000);
  await bot.app.actions.drain();
  expect(await stored(id)).toMatchObject({ status: "PARTIAL" });
  expect(await awardsOf(eventId)).toHaveLength(4);
  expect(sorted(promotionDms(bot).map((call) => call.args[0]))).toEqual(
    sorted([host, ...stays].map((m) => m.userId)),
  );
  const [warned] = await database.db
    .select({ status: actionItem.status, note: actionItem.note })
    .from(actionItem)
    .where(eq(actionItem.key, `badges:${left.userId}`));
  expect(warned).toEqual({
    status: "WARNED",
    note: "That member is no longer in the server. Their award stands.",
  });

  const again = await finalize(bot, eventId, "without", host);
  bot.stop();
  expect(await stored(again)).toMatchObject({
    status: "FAILED",
    report: { headline: "This event review has already been finalized." },
  });
  expect(await awardsOf(eventId)).toHaveLength(4);
});

test("a member read that fails on every attempt ends PARTIAL with the awards saved and no badge or DM", async () => {
  const host = buildMember();
  const attendee = buildMember();
  const bot = await botWith([host, attendee]);
  const { eventId } = await review(host, [attendee]);

  for (let n = 0; n < MAX_ATTEMPTS; n += 1) {
    bot.discord.failNext("listMembers", new DiscordError("unavailable"));
  }
  const id = await finalize(bot, eventId, "with", host);
  for (let n = 1; n < MAX_ATTEMPTS; n += 1) {
    expect(await stored(id)).toMatchObject({ status: "QUEUED" });
    bot.clock.advance(15 * MINUTE);
    await bot.app.actions.drain();
  }
  bot.stop();

  expect(await stored(id)).toMatchObject({
    status: "PARTIAL",
    report: {
      headline: expect.stringContaining(
        "merits awarded to 2 members. Badge roles were not set and promotion DMs were not sent.",
      ),
      lines: expect.arrayContaining([
        "Review finalized and merits saved: done.",
        "Member read for badge roles and DMs: may or may not have been done; it did not complete before I stopped retrying.",
      ]),
    },
  });
  expect(await awardsOf(eventId)).toHaveLength(2);
  expect(await stateOf(eventId)).toBe("FINALIZED_WITH_MERITS");
  expect(promotionDms(bot)).toHaveLength(0);
  expect(
    bot.discord.data.members.filter((m) => m.roleIds.length > 0),
  ).toHaveLength(0);
});

test("without merits no award is written, and a Tier 0 event writes zero-point awards", async () => {
  const host = buildMember();
  const attendee = buildMember();
  const bot = await botWith([host, attendee]);
  const without = await review(host, [attendee]);
  const tier0 = await review(host, [attendee], "TIER_0");

  await finalize(bot, without.eventId, "without", host);
  await finalize(bot, tier0.eventId, "with", host);
  bot.stop();
  expect(promotionDms(bot).map((call) => call.args[0])).toEqual([host.userId]);

  expect(await stateOf(without.eventId)).toBe("FINALIZED_NO_MERITS");
  expect(await awardsOf(without.eventId)).toEqual([]);
  expect(await awardsOf(tier0.eventId)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        discordUserId: attendee.userId,
        points: 0,
        source: "ATTENDANCE",
        reason: "Awarded for attending",
      }),
      expect.objectContaining({ discordUserId: host.userId, source: "HOST" }),
    ]),
  );
});

async function holding<T>(work: (tx: Tx) => Promise<T>) {
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const done = database.db.transaction(async (tx) => {
    const result = await work(tx);
    held.resolve();
    await release.promise;
    return result;
  });
  await held.promise;
  return { done, release: () => release.resolve() };
}

async function waitForLockWaiter(): Promise<void> {
  for (;;) {
    const waiting = await database.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((waiting.rows[0]?.n ?? 0) > 0) return;
  }
}

test("a decision made while finalization holds the lock is either counted or refused", async () => {
  const { db } = database;
  const host = buildMember();
  const attendees = [buildMember(), buildMember()];
  const first = await review(host, attendees);
  const second = await review(host, attendees);
  const now = TEST_START;
  const decide = (tx: Tx, { eventId, userIds }: typeof first) =>
    setDecision(tx, {
      eventId,
      targetUserId: userIds[0]!,
      decision: "NO_MERIT",
      page: 1,
      now,
    });
  const close = (tx: Tx, { eventId, hostUserId }: typeof first) =>
    finalizeReview(tx, {
      eventId,
      withMerits: true,
      finalizerUserId: hostUserId,
      now,
    });

  const finalizing = await holding((tx) => close(tx, first));
  const refused = db.transaction((tx) => decide(tx, first));
  await waitForLockWaiter();
  finalizing.release();
  expect((await finalizing.done)?.awarded).toHaveLength(3);
  expect(await refused).toBeUndefined();

  const deciding = await holding((tx) => decide(tx, second));
  const counted = db.transaction((tx) => close(tx, second));
  await waitForLockWaiter();
  deciding.release();
  expect(await deciding.done).toBeDefined();
  const awarded = (await counted)?.awarded ?? [];
  expect(sorted(awarded.map((a) => a.discordUserId))).toEqual(
    sorted([host, attendees[1]!].map((m) => m.userId)),
  );
});

test("finalize starts and saves merits while another bulk run holds the bulk slot", async () => {
  const gate = Promise.withResolvers<void>();
  const hog = defineAction({
    kind: "test.bulk-hog",
    input: z.object({}),
    bulk: true,
    async run(ctx) {
      await ctx.step("hold", () => gate.promise);
    },
  });
  const [host, alice] = [buildMember(), buildMember()];
  const bot = await createTestApp({
    db: database.db,
    discord: new FakeDiscord({ members: [host, alice] }),
    actions: [...definitions, hog],
  });
  const { eventId } = await review(host, [alice]);
  const held = await bot.app.actions.submit(hog.kind, {}, { source: "system" });
  expect(held).toMatchObject({ status: "RUNNING" });
  const row = await bot.app.actions.submit(
    "event.finalize",
    { args: [String(eventId), "with"], messageId: "1" },
    { source: "button", actorDiscordUserId: host.userId },
  );
  expect(row).toMatchObject({ status: "RUNNING" });
  gate.resolve();
  await bot.app.actions.drain();
  expect(await stored(row!.id)).toMatchObject({ status: "SUCCEEDED" });
  bot.stop();
});
