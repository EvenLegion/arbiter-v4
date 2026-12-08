import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  event,
  eventMessage,
  eventParticipantStat,
  eventReviewDecision,
  user,
} from "../../db/schema/index.ts";
import { transitionEvent } from "../events/store.ts";
import { durationSeconds, meritThreshold, type Durations } from "./policy.ts";

type Queryable = Db | Tx;

async function settleAttendance(
  tx: Tx,
  eventId: number,
  durations: Durations,
  now: Date,
): Promise<void> {
  const seconds = durations.actualSeconds;
  const at = sql`(${now.toISOString()}::timestamptz at time zone 'UTC')`;
  const attended = sql`least(s."attendedSeconds", ${seconds}::int)`;
  const threshold = meritThreshold(durations);
  const decision =
    threshold === null
      ? sql`'NO_MERIT'`
      : sql`case when ${attended} >= ${threshold}::int then 'MERIT' else 'NO_MERIT' end`;
  await tx.execute(sql`
    with capped as (
      update "EventParticipantStat" s
      set "attendedSeconds" = ${seconds}::int, "updatedAt" = ${at}
      where s."eventSessionId" = ${eventId}
        and ${seconds}::int > 0
        and s."attendedSeconds" > ${seconds}::int
    )
    insert into "EventReviewDecision"
      ("eventSessionId", "targetUserId", "decision", "updatedAt")
    select s."eventSessionId", s."userId",
      (${decision})::"EventReviewDecisionKind", ${at}
    from "EventParticipantStat" s
    where s."eventSessionId" = ${eventId}
    on conflict ("eventSessionId", "targetUserId") do nothing
  `);
}

export async function endEvent(tx: Tx, eventId: number, now: Date) {
  const ended = await transitionEvent(tx, {
    eventId,
    from: "ACTIVE",
    to: "ENDED_PENDING_REVIEW",
    set: { endedAt: now, reviewReadyAt: now },
  });
  if (ended === undefined) return undefined;
  const actualSeconds = durationSeconds(ended.startedAt, now);
  const expectedMinutes = ended.expectedEventDuration;
  await settleAttendance(tx, eventId, { actualSeconds, expectedMinutes }, now);
  return ended.name;
}

export async function markReviewReady(tx: Tx, eventId: number, now: Date) {
  const [ready] = await tx
    .update(event)
    .set({ reviewReadyAt: now })
    .where(
      and(
        eq(event.id, eventId),
        eq(event.state, "ENDED_PENDING_REVIEW"),
        isNull(event.reviewReadyAt),
      ),
    )
    .returning({
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      expectedMinutes: event.expectedEventDuration,
    });
  if (ready === undefined) return false;
  const actualSeconds = durationSeconds(ready.startedAt, ready.endedAt);
  const { expectedMinutes } = ready;
  await settleAttendance(tx, eventId, { actualSeconds, expectedMinutes }, now);
  return true;
}

export async function unreadyReviews(db: Queryable): Promise<number[]> {
  const rows = await db
    .select({ id: event.id })
    .from(event)
    .where(
      and(eq(event.state, "ENDED_PENDING_REVIEW"), isNull(event.reviewReadyAt)),
    )
    .orderBy(asc(event.id));
  return rows.map((row) => row.id);
}

export async function loadReview(db: Queryable, eventId: number) {
  const attendees = db
    .select({ n: count() })
    .from(eventParticipantStat)
    .where(eq(eventParticipantStat.eventSessionId, event.id));
  const [row] = await db
    .select({
      id: event.id,
      state: event.state,
      threadId: event.threadId,
      startedAt: event.startedAt,
      endedAt: event.endedAt,
      expectedMinutes: event.expectedEventDuration,
      attendees: sql<number>`(${attendees})::int`,
      stored: {
        kind: eventMessage.kind,
        channelId: eventMessage.channelId,
        messageId: eventMessage.messageId,
      },
    })
    .from(event)
    .leftJoin(
      eventMessage,
      and(
        eq(eventMessage.eventSessionId, event.id),
        eq(eventMessage.kind, "REVIEW"),
      ),
    )
    .where(eq(event.id, eventId));
  return row;
}

export type ReviewView = NonNullable<Awaited<ReturnType<typeof loadReview>>>;

export async function meritRecipients(
  db: Queryable,
  eventId: number,
): Promise<string[]> {
  const rows = await db
    .select({ discordUserId: user.discordUserId })
    .from(eventReviewDecision)
    .innerJoin(user, eq(user.id, eventReviewDecision.targetUserId))
    .where(
      and(
        eq(eventReviewDecision.eventSessionId, eventId),
        eq(eventReviewDecision.decision, "MERIT"),
      ),
    )
    .orderBy(asc(user.discordUserId));
  return rows.map((row) => row.discordUserId);
}
