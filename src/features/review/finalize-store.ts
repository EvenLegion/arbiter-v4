import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import { event } from "../../db/schema/index.ts";

export interface Finalization {
  readonly eventId: number;
  readonly withMerits: boolean;
  readonly finalizerUserId: string;
  readonly now: Date;
}

export const ATTENDED_REASON = "Awarded for attending";
export const HOSTED_REASON = "Awarded for hosting";

async function saveEventAwards(tx: Tx, finalization: Finalization) {
  const { eventId, finalizerUserId } = finalization;
  const at = sql`(${finalization.now.toISOString()}::timestamptz at time zone 'UTC')`;
  const result = await tx.execute<{
    discordUserId: string;
    points: number;
    before: number;
    hosted: boolean;
  }>(
    sql`
    with awarded as (
      insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "reason",
        "eventSessionId", "createdAt", "updatedAt", "points", "source", "retryKey")
      select d."targetUserId", ${finalizerUserId}::text, t."meritTypeId", ${ATTENDED_REASON}::text,
        e."id", ${at}, ${at}, mt."meritAmount", 'ATTENDANCE'::"MeritSource",
        'event:' || e."id" || ':attendee:' || d."targetUserId"
      from "Event" e
      join "EventTier" t on t."id" = e."eventTierId"
      join "MeritType" mt on mt."id" = t."meritTypeId"
      join "EventReviewDecision" d on d."eventSessionId" = e."id"
      join "EventParticipantStat" s
        on s."eventSessionId" = d."eventSessionId" and s."userId" = d."targetUserId"
      where e."id" = ${eventId}::int and d."decision" = 'MERIT'
      union all
      select e."hostUserId", ${finalizerUserId}::text, h."id", ${HOSTED_REASON}::text,
        e."id", ${at}, ${at}, h."meritAmount", 'HOST'::"MeritSource",
        'event:' || e."id" || ':host'
      from "Event" e
      join "MeritType" h on h."code" = 'CENTURION_HOST_MERIT'
      where e."id" = ${eventId}::int
      on conflict ("retryKey") do nothing
      returning "userId", "points", "source"
    )
    select u."discordUserId", sum(a."points")::int as "points",
      bool_or(a."source" = 'HOST') as "hosted",
      (
        select coalesce(sum(coalesce(m."points", mt."meritAmount")), 0)
        from "Merit" m
        join "MeritType" mt on mt."id" = m."meritTypeId"
        where m."userId" = u."id"
      )::int as "before"
    from awarded a
    join "User" u on u."id" = a."userId"
    group by u."id", u."discordUserId"
    order by u."discordUserId"
  `,
  );
  const awarded = result.rows.map((row) => ({
    discordUserId: row.discordUserId,
    points: row.points,
    before: row.before,
  }));
  return { awarded, hosted: result.rows.some((row) => row.hosted) };
}

export async function finalizeReview(tx: Tx, finalization: Finalization) {
  const [finalized] = await tx
    .update(event)
    .set({
      state: finalization.withMerits
        ? "FINALIZED_WITH_MERITS"
        : "FINALIZED_NO_MERITS",
      reviewFinalizedAt: finalization.now,
      reviewFinalizedByUserId: finalization.finalizerUserId,
    })
    .where(
      and(
        eq(event.id, finalization.eventId),
        eq(event.state, "ENDED_PENDING_REVIEW"),
        isNotNull(event.reviewReadyAt),
      ),
    )
    .returning({ name: event.name });
  if (finalized === undefined) return undefined;
  const saved = finalization.withMerits
    ? await saveEventAwards(tx, finalization)
    : { awarded: [], hosted: false };
  return { name: finalized.name, ...saved };
}
