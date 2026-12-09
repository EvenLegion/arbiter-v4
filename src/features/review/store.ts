import {
  and,
  asc,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  notExists,
  notLike,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  event,
  eventMessage,
  eventParticipantStat,
  eventReviewDecision,
  user,
} from "../../db/schema/index.ts";
import { PENDING_MESSAGE, PENDING_THREAD } from "../events/policy.ts";
import { transitionEvent } from "../events/store.ts";
import {
  durationSeconds,
  meritThreshold,
  REVIEW_PAGE_SIZE,
  type Decision,
  type Durations,
} from "./policy.ts";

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
      ("eventSessionId", "targetUserId", "decision", "createdAt", "updatedAt")
    select s."eventSessionId", s."userId",
      (${decision})::"EventReviewDecisionKind", ${at}, ${at}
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

export const REPAIR_WINDOW_MS = 7 * 24 * 60 * 60_000;

export async function unreadyReviews(
  db: Queryable,
  now: Date,
): Promise<number[]> {
  const posted = db
    .select({ id: eventMessage.id })
    .from(eventMessage)
    .where(
      and(
        eq(eventMessage.eventSessionId, event.id),
        eq(eventMessage.kind, "REVIEW"),
        notLike(eventMessage.messageId, `${PENDING_MESSAGE}%`),
      ),
    );
  const rows = await db
    .select({ id: event.id })
    .from(event)
    .where(
      and(
        eq(event.state, "ENDED_PENDING_REVIEW"),
        or(
          isNull(event.reviewReadyAt),
          and(
            gte(event.endedAt, new Date(now.getTime() - REPAIR_WINDOW_MS)),
            notLike(event.threadId, `${PENDING_THREAD}%`),
            notExists(posted),
          ),
        ),
      ),
    )
    .orderBy(asc(event.id));
  return rows.map((row) => row.id);
}

export interface ReviewRow {
  readonly userId: string;
  readonly attendedSeconds: number;
  readonly discordUserId: string;
  readonly discordUsername: string;
  readonly discordNickname: string;
  readonly decision: Decision | null;
}

const attendeeCount = (eventId: number) => sql<number>`(
  select count(*)::int from "EventParticipantStat" c
  where c."eventSessionId" = ${eventId}::int
)`;

const MAX_PAGE = 10_000;

function shownPage(eventId: number, page: number) {
  const asked = Math.min(Math.max(1, Math.trunc(page)), MAX_PAGE);
  const pages = sql`greatest(1, ceil(${attendeeCount(eventId)} / ${REVIEW_PAGE_SIZE}::numeric))::int`;
  return sql<number>`least(${asked}::int, ${pages})`;
}

function pageRows(eventId: number, page: number, decision: SQL) {
  return sql<ReviewRow[]>`(
    select coalesce(json_agg(p order by p."attendedSeconds" desc, p."userId"), '[]'::json)
    from (
      select s."userId", s."attendedSeconds", u."discordUserId",
        u."discordUsername", u."discordNickname", ${decision} as "decision"
      from "EventParticipantStat" s
      join "User" u on u."id" = s."userId"
      left join "EventReviewDecision" d
        on d."eventSessionId" = s."eventSessionId" and d."targetUserId" = s."userId"
      where s."eventSessionId" = ${eventId}::int
      order by s."attendedSeconds" desc, s."userId"
      limit ${REVIEW_PAGE_SIZE}::int
      offset (${shownPage(eventId, page)} - 1) * ${REVIEW_PAGE_SIZE}::int
    ) p
  )`;
}

function reviewFields(eventId: number, page: number, decision: SQL) {
  return {
    id: event.id,
    state: event.state,
    threadId: event.threadId,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    reviewReadyAt: event.reviewReadyAt,
    expectedMinutes: event.expectedEventDuration,
    trackedSeconds: event.trackedSeconds,
    trackingLastTickAt: event.trackingLastTickAt,
    attendees: attendeeCount(eventId),
    page: shownPage(eventId, page),
    rows: pageRows(eventId, page, decision),
    stored: {
      kind: eventMessage.kind,
      channelId: eventMessage.channelId,
      messageId: eventMessage.messageId,
    },
  };
}

const reviewMessage = and(
  eq(eventMessage.eventSessionId, event.id),
  eq(eventMessage.kind, "REVIEW"),
);

export async function loadReview(db: Queryable, eventId: number, page = 1) {
  const fields = reviewFields(eventId, page, sql`d."decision"`);
  const [row] = await db
    .select(fields)
    .from(event)
    .leftJoin(eventMessage, reviewMessage)
    .where(eq(event.id, eventId));
  return row;
}

export type ReviewView = NonNullable<Awaited<ReturnType<typeof loadReview>>>;

export interface DecisionChange {
  readonly eventId: number;
  readonly targetUserId: string;
  readonly decision: Decision;
  readonly page: number;
  readonly now: Date;
}

export async function setDecision(tx: Tx, change: DecisionChange) {
  const { eventId, targetUserId } = change;
  const locked = tx.$with("locked").as(
    tx
      .select({ id: event.id })
      .from(event)
      .where(
        and(
          eq(event.id, eventId),
          eq(event.state, "ENDED_PENDING_REVIEW"),
          isNotNull(event.reviewReadyAt),
        ),
      )
      .for("update"),
  );
  const saved = tx.$with("saved").as(
    tx
      .update(eventReviewDecision)
      .set({ decision: change.decision, updatedAt: change.now })
      .where(
        and(
          eq(eventReviewDecision.eventSessionId, eventId),
          eq(eventReviewDecision.targetUserId, targetUserId),
          exists(tx.select({ id: locked.id }).from(locked)),
        ),
      )
      .returning({
        targetUserId: eventReviewDecision.targetUserId,
        decision: eventReviewDecision.decision,
      }),
  );
  const decision = sql`coalesce((
    select sv."decision" from "saved" sv where sv."targetUserId" = s."userId"
  ), d."decision")`;
  const [row] = await tx
    .with(locked, saved)
    .select({
      ...reviewFields(eventId, change.page, decision),
      saved: sql<Decision | null>`(select sv."decision" from "saved" sv)`,
    })
    .from(event)
    .leftJoin(eventMessage, reviewMessage)
    .where(eq(event.id, eventId));
  return row?.saved == null ? undefined : row;
}

export async function reviewState(db: Queryable, eventId: number) {
  const [row] = await db
    .select({ state: event.state, readyAt: event.reviewReadyAt })
    .from(event)
    .where(eq(event.id, eventId));
  return row;
}

export async function meritRecipients(
  db: Queryable,
  eventId: number,
): Promise<string[]> {
  const rows = await db
    .select({ discordUserId: user.discordUserId })
    .from(eventReviewDecision)
    .innerJoin(user, eq(user.id, eventReviewDecision.targetUserId))
    .innerJoin(
      eventParticipantStat,
      and(
        eq(eventParticipantStat.eventSessionId, eventId),
        eq(eventParticipantStat.userId, eventReviewDecision.targetUserId),
      ),
    )
    .where(
      and(
        eq(eventReviewDecision.eventSessionId, eventId),
        eq(eventReviewDecision.decision, "MERIT"),
      ),
    )
    .orderBy(asc(user.discordUserId));
  return rows.map((row) => row.discordUserId);
}
