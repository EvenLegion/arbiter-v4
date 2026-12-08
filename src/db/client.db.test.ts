import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { event, eventTier, merit, meritType, user } from "./schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./testing/test-database.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LONG_AGO = "2020-01-01 00:00:00";

test("User, Merit and Event round trip through Drizzle as Prisma wrote them", async () => {
  const { db } = database;
  expect(new Date("2026-06-01T00:00:00Z").getTimezoneOffset()).not.toBe(0);
  const startedAt = new Date("2026-03-01T12:34:56.789Z");
  const before = new Date();

  const [member] = await db
    .insert(user)
    .values({
      discordUserId: "100000000000000001",
      discordUsername: "one",
      discordNickname: "One",
      discordAvatarUrl: "",
    })
    .returning();
  const [type] = await db
    .insert(meritType)
    .values({ code: "TIER_1", name: "Tier 1", description: "", meritAmount: 1 })
    .returning();
  const [tier] = await db
    .insert(eventTier)
    .values({
      code: "T1",
      name: "Tier 1",
      description: "",
      meritTypeId: type!.id,
    })
    .returning();
  const [op] = await db
    .insert(event)
    .values({
      hostUserId: member!.id,
      eventTierId: tier!.id,
      threadId: "200000000000000001",
      name: "Op",
      startedAt,
    })
    .returning();
  const [award] = await db
    .insert(merit)
    .values({
      userId: member!.id,
      awardedByUserId: member!.id,
      meritTypeId: type!.id,
      eventSessionId: op!.id,
    })
    .returning();
  const after = new Date();

  expect(member!.id).toMatch(UUID);
  for (const row of [member!, op!, award!]) {
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(row.updatedAt.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  }

  await db.execute(
    sql`update "User" set "updatedAt" = ${LONG_AGO}; update "Event" set "updatedAt" = ${LONG_AGO}; update "Merit" set "updatedAt" = ${LONG_AGO}`.inlineParams(),
  );
  const [renamed] = await db
    .update(user)
    .set({ discordNickname: "Uno" })
    .where(eq(user.id, member!.id))
    .returning();
  const [ended] = await db
    .update(event)
    .set({ state: "ACTIVE" })
    .where(eq(event.id, op!.id))
    .returning();
  const [edited] = await db
    .update(merit)
    .set({ reason: "Fixed" })
    .where(eq(merit.id, award!.id))
    .returning();
  for (const row of [renamed!, ended!, edited!]) {
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
  }

  const [read] = await db.select().from(event).where(eq(event.id, op!.id));
  expect(read!.startedAt?.toISOString()).toBe(startedAt.toISOString());
  const stored = await db.execute<{ startedAt: string }>(
    sql`select "startedAt"::text as "startedAt" from "Event"`,
  );
  expect(stored.rows).toEqual([{ startedAt: "2026-03-01 12:34:56.789" }]);
});
