import {
  and,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  or,
  sql,
} from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  division,
  divisionMembership,
  event,
  eventParticipantStat,
  eventTier,
  user,
} from "../../db/schema/index.ts";
import { MEDAL_EVENT_STATES, STANDALONE_DIVISIONS } from "./policy.ts";

const CHOICES = 25;

const containing = (text: string) =>
  `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`;

export function medalEvents(db: Db, since: Date, text: string) {
  const pattern = containing(text);
  return db
    .select({
      id: event.id,
      name: event.name,
      createdAt: event.createdAt,
      tierName: eventTier.name,
    })
    .from(event)
    .innerJoin(eventTier, eq(eventTier.id, event.eventTierId))
    .where(
      and(
        inArray(event.state, [...MEDAL_EVENT_STATES]),
        gte(event.createdAt, since),
        or(ilike(event.name, pattern), ilike(eventTier.name, pattern)),
      ),
    )
    .orderBy(desc(event.createdAt), desc(event.id))
    .limit(CHOICES);
}

export async function medalEvent(db: Db | Tx, eventId: number, since: Date) {
  const [row] = await db
    .select({ id: event.id, name: event.name, state: event.state })
    .from(event)
    .where(
      and(
        eq(event.id, eventId),
        inArray(event.state, [...MEDAL_EVENT_STATES]),
        gte(event.createdAt, since),
      ),
    );
  return row;
}

export async function singleEligibility(
  db: Db | Tx,
  target: { readonly discordUserId: string; readonly eventId: number | null },
): Promise<{ attended: boolean; standalone: boolean }> {
  const standalone = exists(
    db
      .select({ one: sql`1` })
      .from(divisionMembership)
      .innerJoin(division, eq(division.id, divisionMembership.divisionId))
      .where(
        and(
          eq(divisionMembership.userId, user.id),
          inArray(division.code, [...STANDALONE_DIVISIONS]),
        ),
      ),
  );
  const attended = exists(
    db
      .select({ one: sql`1` })
      .from(eventParticipantStat)
      .where(
        and(
          eq(eventParticipantStat.userId, user.id),
          eq(eventParticipantStat.eventSessionId, target.eventId ?? 0),
        ),
      ),
  );
  const [row] = await db
    .select({
      attended: sql<boolean>`${attended}`,
      standalone: sql<boolean>`${standalone}`,
    })
    .from(user)
    .where(eq(user.discordUserId, target.discordUserId));
  return row ?? { attended: false, standalone: false };
}
