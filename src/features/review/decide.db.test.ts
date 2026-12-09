import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  action,
  event,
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
import { buildEvent, buildMember, snowflake } from "../../testing/fixtures.ts";
import { ensureUsers } from "../members/store.ts";
import type { Decision } from "./policy.ts";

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

async function reviewWith(attendees: number) {
  const { db } = database;
  const members = Array.from({ length: attendees }, () => buildMember());
  const [owner, ...users] = await ensureUsers(db, [host, ...members]);
  const [tier] = await db.select({ id: eventTier.id }).from(eventTier);
  const endedAt = bot.clock.now();
  const startedAt = new Date(endedAt.getTime() - 60 * MINUTE);
  const ids = { hostUserId: owner!.id, eventTierId: tier!.id };
  const state = "ENDED_PENDING_REVIEW";
  const ready = { state, startedAt, endedAt, reviewReadyAt: endedAt } as const;
  const [created] = await db
    .insert(event)
    .values(buildEvent(ids, ready))
    .returning({ id: event.id, threadId: event.threadId });
  const eventId = created!.id;
  const userIds = users.map((u) => u.id);
  await db.insert(stat).values(
    userIds.map((userId, i) => ({
      eventSessionId: eventId,
      userId,
      attendedSeconds: 3600 - i * 60,
    })),
  );
  await db.insert(decision).values(
    userIds.map((targetUserId) => ({
      eventSessionId: eventId,
      targetUserId,
      decision: "MERIT" as const,
    })),
  );
  const messageId = snowflake(630_000 + eventId);
  await db.insert(eventMessage).values({
    eventSessionId: eventId,
    kind: "REVIEW",
    channelId: created!.threadId,
    messageId,
  });
  const discordIds = members.map((m) => m.userId);
  return { eventId, userIds, discordIds, messageId };
}

async function decide(
  eventId: number,
  targetUserId: string,
  target: Decision,
  page = 1,
) {
  const before = database.db.statements();
  const args = [String(eventId), targetUserId, target, String(page)];
  const row = await bot.app.actions.submit(
    "review.decide",
    { args, messageId: "1" },
    { source: "button", actorDiscordUserId: host.userId },
  );
  await bot.app.actions.drain();
  const claimInDrain = 1;
  const statements = database.db.statements() - before - claimInDrain;
  const [done] = await database.db
    .select({ status: action.status, report: action.report })
    .from(action)
    .where(eq(action.id, row!.id));
  return { ...done!, statements };
}

async function stored(eventId: number, targetUserId: string) {
  const [row] = await database.db
    .select({ decision: decision.decision })
    .from(decision)
    .where(
      and(
        eq(decision.eventSessionId, eventId),
        eq(decision.targetUserId, targetUserId),
      ),
    );
  return row?.decision;
}

function lastEdit(messageId: string, from: number): unknown {
  const edits = bot.discord.calls
    .slice(from)
    .filter((c) => c.method === "editMessage" && c.args[1] === messageId);
  return edits.at(-1)?.args[2];
}

test("setting the same decision twice gives the same result, in at most 5 statements, and shows the presser's page", async () => {
  const review = await reviewWith(12);
  const { eventId, messageId } = review;
  const target = review.userIds[11]!;
  const sent = bot.discord.calls.length;

  for (let run = 0; run < 2; run += 1) {
    const result = await decide(eventId, target, "NO_MERIT", 2);
    expect(result.status).toBe("SUCCEEDED");
    expect(result.statements).toBeLessThanOrEqual(5);
    expect(await stored(eventId, target)).toBe("NO_MERIT");
  }

  const shown = lastEdit(messageId, sent);
  const lines = [
    `11. <@${review.discordIds[10]}> - 50 min (83%) - **Merit**`,
    `12. <@${review.discordIds[11]}> - 49 min (82%) - **No Merit**`,
  ];
  expect(shown).toMatchObject({
    embeds: [
      {
        fields: expect.arrayContaining([
          { name: "Page", value: "2/2", inline: true },
          { name: "Attendees", value: lines.join("\n"), inline: false },
        ]),
      },
    ],
  });
  expect(JSON.stringify(shown)).toContain(
    `review:decide:${eventId}:${target}:MERIT:2`,
  );
});

test("two different targets leave the last one stored", async () => {
  const { eventId, userIds } = await reviewWith(3);
  const target = userIds[0]!;
  await decide(eventId, target, "NO_MERIT");
  await decide(eventId, target, "MERIT");
  expect(await stored(eventId, target)).toBe("MERIT");
  await decide(eventId, target, "NO_MERIT");
  expect(await stored(eventId, target)).toBe("NO_MERIT");
});

test("after finalization a decision changes nothing and is reported as closed", async () => {
  const { eventId, userIds, messageId } = await reviewWith(2);
  await database.db
    .update(event)
    .set({ state: "FINALIZED_WITH_MERITS" })
    .where(eq(event.id, eventId));
  const sent = bot.discord.calls.length;
  const result = await decide(eventId, userIds[0]!, "NO_MERIT");
  expect(result).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("already submitted") },
  });
  expect(await stored(eventId, userIds[0]!)).toBe("MERIT");
  expect(lastEdit(messageId, sent)).toBeUndefined();
});
