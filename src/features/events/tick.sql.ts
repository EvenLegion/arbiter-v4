import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";

export interface Tick {
  readonly eventId: number;
  readonly now: Date;
  readonly intervalSeconds: number;
  readonly discordUserIds: readonly string[];
}

export interface TickResult {
  readonly applied: boolean;
  readonly credited: number;
  readonly active: boolean;
  readonly lastTickAt: Date | null;
}

interface Row extends Record<string, unknown> {
  readonly applied: number;
  readonly credited: number;
  readonly active: boolean;
  readonly lastTickAt: number | null;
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
  const { rows } = await db.execute<Row>(sql`
    with ticked as (
      update "Event" e
      set "trackingLastTickAt" = ${last} + ${interval}
            * floor(extract(epoch from (${now} - ${last})) / ${seconds}::int),
          "trackedSeconds" = e."trackedSeconds" + ${seconds}::int
      where e."id" = ${eventId}
        and e."state" = 'ACTIVE'
        and ${last} <= ${now} - ${interval}
      returning e."id", e."trackingLastTickAt"
    ), voices as (
      select u."id", u."mergedIntoUserId"
      from "User" u
      where u."discordUserId" = any(${ids}::text[])
      for key share
    ), present as (
      select distinct coalesce(v."mergedIntoUserId", v."id") as "userId"
      from voices v
    ), credited as (
      insert into "EventParticipantStat" as s
        ("eventSessionId", "userId", "attendedSeconds", "updatedAt")
      select t."id", p."userId", ${seconds}::int, ${now}
      from ticked t cross join present p
      on conflict ("eventSessionId", "userId") do update
      set "attendedSeconds" = s."attendedSeconds" + excluded."attendedSeconds",
          "updatedAt" = excluded."updatedAt"
      returning 1
    )
    select
      (select count(*) from ticked)::int as "applied",
      (select count(*) from credited)::int as "credited",
      e."state" = 'ACTIVE' as "active",
      (extract(epoch from coalesce(
        (select "trackingLastTickAt" from ticked), ${last}
      )) * 1000)::float8 as "lastTickAt"
    from "Event" e
    where e."id" = ${eventId}
  `);
  const [row] = rows;
  if (row === undefined) {
    return { applied: false, credited: 0, active: false, lastTickAt: null };
  }
  return {
    applied: row.applied > 0,
    credited: row.credited,
    active: row.active,
    lastTickAt: row.lastTickAt === null ? null : new Date(row.lastTickAt),
  };
}
