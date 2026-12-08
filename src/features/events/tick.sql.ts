import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { TRACKED_KINDS } from "./policy.ts";

export interface Tick {
  readonly eventId: number;
  readonly now: Date;
  readonly intervalSeconds: number;
  readonly channels: number;
  readonly discordUserIds: readonly string[];
}

export interface TickResult {
  readonly applied: boolean;
  readonly active: boolean;
  readonly stale: boolean;
  readonly lastTickAt: Date | null;
}

export async function tickEvent(
  db: Pick<Db, "execute">,
  tick: Tick,
): Promise<TickResult> {
  const { eventId, intervalSeconds: seconds } = tick;
  const now = sql`(${tick.now.toISOString()}::timestamptz at time zone 'UTC')`;
  const interval = sql`make_interval(secs => ${seconds}::int)`;
  const last = sql`coalesce(e."trackingLastTickAt", e."startedAt")`;
  const ids = sql.param([...new Set(tick.discordUserIds)]);
  const channels = sql`(
    select count(*) from "EventChannel" c
    where c."eventSessionId" = e."id"
      and c."kind"::text = any(${sql.param([...TRACKED_KINDS])}::text[])
  )::int`;
  const { rows } = await db.execute<{
    applied: number;
    active: boolean;
    stale: boolean;
    lastTickAt: number | null;
  }>(sql`
    with ticked as (
      update "Event" e
      set "trackingLastTickAt" = ${last} + ${interval}
            * floor(extract(epoch from (${now} - ${last})) / ${seconds}::int),
          "trackedSeconds" = e."trackedSeconds" + ${seconds}::int
      where e."id" = ${eventId}
        and e."state" = 'ACTIVE'
        and ${last} <= ${now} - ${interval}
        and ${channels} = ${tick.channels}::int
      returning e."id", e."trackingLastTickAt"
    ), voices as (
      select u."id", u."mergedIntoUserId"
      from "User" u
      where u."discordUserId" = any(${ids}::text[])
      order by u."id"
      for key share
    ), present as (
      select distinct coalesce(v."mergedIntoUserId", v."id") as "userId"
      from voices v
    ), credited as (
      insert into "EventParticipantStat" as s
        ("eventSessionId", "userId", "attendedSeconds", "createdAt", "updatedAt")
      select t."id", p."userId", ${seconds}::int, ${now}, ${now}
      from ticked t cross join present p
      on conflict ("eventSessionId", "userId") do update
      set "attendedSeconds" = s."attendedSeconds" + excluded."attendedSeconds",
          "updatedAt" = excluded."updatedAt"
    )
    select
      (select count(*) from ticked)::int as "applied",
      e."state" = 'ACTIVE' as "active",
      ${channels} <> ${tick.channels}::int as "stale",
      (extract(epoch from coalesce(
        (select "trackingLastTickAt" from ticked), ${last}
      )) * 1000)::float8 as "lastTickAt"
    from "Event" e
    where e."id" = ${eventId}
  `);
  const [row] = rows;
  if (row === undefined) {
    return { applied: false, active: false, stale: false, lastTickAt: null };
  }
  return {
    applied: row.applied > 0,
    active: row.active,
    stale: row.stale,
    lastTickAt: row.lastTickAt === null ? null : new Date(row.lastTickAt),
  };
}
