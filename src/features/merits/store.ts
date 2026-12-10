import {
  and,
  asc,
  countDistinct,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../../db/client.ts";
import {
  event,
  eventTier,
  merit,
  meritType,
  meritTypeCode,
  user,
} from "../../db/schema/index.ts";

type Queryable = Pick<Db, "insert" | "select">;

export type Award = typeof merit.$inferSelect;

export type NewAward = Omit<
  typeof merit.$inferInsert,
  "id" | "points" | "source" | "retryKey"
> & {
  readonly points: number;
  readonly source: NonNullable<Award["source"]>;
  readonly retryKey: string;
};

export async function saveAwards(
  db: Queryable,
  awards: readonly NewAward[],
): Promise<Award[]> {
  const keys = new Set<string>();
  const unique = awards.filter(
    (a) => !keys.has(a.retryKey) && Boolean(keys.add(a.retryKey)),
  );
  if (unique.length === 0) return [];
  const inserted = await db
    .insert(merit)
    .values(unique)
    .onConflictDoNothing({ target: merit.retryKey })
    .returning();
  const rows =
    inserted.length === unique.length
      ? inserted
      : await db
          .select()
          .from(merit)
          .where(
            inArray(
              merit.retryKey,
              unique.map((a) => a.retryKey),
            ),
          );
  const byKey = new Map(rows.map((row) => [row.retryKey, row]));
  return unique.map((award) => {
    const row = byKey.get(award.retryKey);
    if (row === undefined) {
      throw new Error(`Award ${award.retryKey} was neither saved nor found`);
    }
    return row;
  });
}

const points = sql<number>`coalesce(${merit.points}, ${meritType.meritAmount})`;

export function meritTotalsByUser(db: Db) {
  return db
    .select({
      userId: merit.userId,
      total: sql<number>`coalesce(sum(${points}), 0)::int`.as("total"),
    })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .groupBy(merit.userId)
    .as("merit_totals");
}

export async function meritTotals(
  db: Pick<Db, "select">,
  discordUserIds?: readonly string[],
): Promise<Map<string, number>> {
  if (discordUserIds?.length === 0) return new Map();
  const total = sql<number>`coalesce(sum(${points}), 0)::int`;
  const query = db
    .select({ discordUserId: user.discordUserId, total })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .innerJoin(user, eq(user.id, merit.userId));
  const rows = await (
    discordUserIds === undefined
      ? query
      : query.where(inArray(user.discordUserId, [...discordUserIds]))
  ).groupBy(user.discordUserId);
  return new Map(rows.map((row) => [row.discordUserId, row.total]));
}

export interface MeritSummary {
  readonly total: number;
  readonly awards: number;
  readonly events: number;
}

export async function meritSummary(
  db: Db,
  discordUserId: string,
): Promise<MeritSummary> {
  const [row] = await db
    .select({
      total: sql<number>`coalesce(sum(${points}), 0)::int`,
      awards: sql<number>`count(${merit.id})::int`,
      events: countDistinct(merit.eventSessionId),
    })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .innerJoin(user, eq(user.id, merit.userId))
    .where(eq(user.discordUserId, discordUserId));
  return row ?? { total: 0, awards: 0, events: 0 };
}

export interface HistoryEntry {
  readonly id: number;
  readonly points: number;
  readonly typeName: string;
  readonly reason: string | null;
  readonly createdAt: Date;
  readonly event: { readonly id: number; readonly name: string } | null;
  readonly awardedByName: string;
}

const awarder = alias(user, "awarder");

export async function meritHistory(
  db: Db,
  discordUserId: string,
  page: { readonly offset: number; readonly limit: number },
): Promise<HistoryEntry[]> {
  const rows = await db
    .select({
      id: merit.id,
      points,
      typeName: meritType.name,
      reason: merit.reason,
      createdAt: merit.createdAt,
      eventId: event.id,
      eventName: event.name,
      awarderNickname: awarder.discordNickname,
      awarderUsername: awarder.discordUsername,
    })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .innerJoin(user, eq(user.id, merit.userId))
    .innerJoin(awarder, eq(awarder.id, merit.awardedByUserId))
    .leftJoin(event, eq(event.id, merit.eventSessionId))
    .where(eq(user.discordUserId, discordUserId))
    .orderBy(desc(merit.createdAt), desc(merit.id))
    .offset(page.offset)
    .limit(page.limit);
  return rows.map((row) => ({
    id: row.id,
    points: row.points,
    typeName: row.typeName,
    reason: row.reason,
    createdAt: row.createdAt,
    event:
      row.eventId === null || row.eventName === null
        ? null
        : { id: row.eventId, name: row.eventName },
    awardedByName: row.awarderNickname || row.awarderUsername,
  }));
}

export interface GiveLookup {
  readonly type: {
    readonly id: number;
    readonly name: string;
    readonly meritAmount: number;
    readonly isManualAwardable: boolean;
  } | null;
  readonly event:
    | { readonly id: number; readonly name: string; readonly createdAt: Date }
    | null
    | undefined;
  readonly total: number;
}

type TypeCode = (typeof meritTypeCode.enumValues)[number];

const isTypeCode = (code: string): code is TypeCode =>
  meritTypeCode.enumValues.some((value) => value === code);

export async function giveLookup(
  db: Pick<Db, "select">,
  request: {
    readonly code: string;
    readonly eventId: number | undefined;
    readonly memberId: string;
  },
): Promise<GiveLookup> {
  const { code, eventId, memberId } = request;
  if (!isTypeCode(code)) return { type: null, event: undefined, total: 0 };
  const prior = db
    .select({ total: sql`coalesce(sum(${points}), 0)` })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .innerJoin(user, eq(user.id, merit.userId))
    .where(eq(user.discordUserId, memberId));
  const [row] = await db
    .select({
      total: sql<number>`(${prior})::int`,
      type: {
        id: meritType.id,
        name: meritType.name,
        meritAmount: meritType.meritAmount,
        isManualAwardable: meritType.isManualAwardable,
      },
      event: { id: event.id, name: event.name, createdAt: event.createdAt },
    })
    .from(meritType)
    .leftJoin(event, eventId === undefined ? sql`false` : eq(event.id, eventId))
    .where(eq(meritType.code, code));
  return {
    type: row?.type ?? null,
    event: eventId === undefined ? undefined : (row?.event ?? null),
    total: row?.total ?? 0,
  };
}

const CHOICES = 25;

const containing = (text: string) =>
  `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`;

export function manualTypes(db: Db, text: string) {
  return db
    .select({
      code: meritType.code,
      name: meritType.name,
      meritAmount: meritType.meritAmount,
    })
    .from(meritType)
    .where(
      and(
        eq(meritType.isManualAwardable, true),
        or(
          ilike(sql`${meritType.code}::text`, containing(text)),
          ilike(meritType.name, containing(text)),
          ilike(meritType.description, containing(text)),
        ),
      ),
    )
    .orderBy(desc(meritType.meritAmount), asc(meritType.name))
    .limit(CHOICES);
}

export function recentEvents(db: Db, since: Date, text: string) {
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
        gte(event.createdAt, since),
        or(
          ilike(event.name, containing(text)),
          ilike(eventTier.name, containing(text)),
        ),
      ),
    )
    .orderBy(desc(event.createdAt), desc(event.id))
    .limit(CHOICES);
}
