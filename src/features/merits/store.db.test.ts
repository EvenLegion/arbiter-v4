import { count, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  event,
  eventTier,
  merit,
  meritType,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildAward, buildEvent, buildUser } from "../../testing/fixtures.ts";
import {
  meritHistory,
  meritSummary,
  meritTotals,
  saveAwards,
} from "./store.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("meritTotals for one user and for all users is one statement each, with a demerit", async () => {
  const { db } = database;
  const [staff, alice, bob, carol] = await db
    .insert(user)
    .values([buildUser(), buildUser(), buildUser(), buildUser()])
    .returning();
  const types = await db.select().from(meritType);
  const typeId = (code: string) => types.find((t) => t.code === code)?.id ?? 0;
  if (!staff || !alice || !bob || !carol) throw new Error("users not inserted");
  const award = (userId: string, code: string, points?: number) =>
    buildAward(
      { userId, awardedByUserId: staff.id, meritTypeId: typeId(code) },
      points === undefined ? {} : { points },
    );
  await db
    .insert(merit)
    .values([
      award(alice.id, "TIER_3"),
      award(alice.id, "TRAINING", 5),
      award(alice.id, "DEMERIT"),
      award(bob.id, "DEMERIT", -2),
      award(bob.id, "TIER_0"),
    ]);

  let before = db.statements();
  const one = await meritTotals(db, [alice.discordUserId]);
  expect(db.statements() - before).toBe(1);
  expect(one).toEqual(new Map([[alice.discordUserId, 7]]));

  before = db.statements();
  const all = await meritTotals(db);
  expect(db.statements() - before).toBe(1);
  expect(all).toEqual(
    new Map([
      [alice.discordUserId, 7],
      [bob.discordUserId, -2],
    ]),
  );
  expect(all.has(carol.discordUserId)).toBe(false);
});

test("saving the same retry keys twice leaves one row each and returns the same rows; 101 awards are one insert", async () => {
  const { db } = database;
  const [staff, ...members] = await db
    .insert(user)
    .values(Array.from({ length: 102 }, () => buildUser()))
    .returning();
  if (!staff) throw new Error("users not inserted");
  const [tier1] = await db
    .select()
    .from(meritType)
    .where(eq(meritType.code, "TIER_1"));
  const awards = members.map((m) => ({
    userId: m.id,
    awardedByUserId: staff.id,
    meritTypeId: tier1?.id ?? 0,
    points: tier1?.meritAmount ?? 0,
    source: "ATTENDANCE" as const,
    retryKey: `event:1:attendee:${m.id}`,
  }));

  let before = db.statements();
  const first = await saveAwards(db, awards);
  expect(db.statements() - before).toBe(1);
  expect(first).toHaveLength(101);

  before = db.statements();
  const second = await saveAwards(db, awards);
  expect(db.statements() - before).toBe(2);
  expect(second).toEqual(first);

  const stored = await db
    .select({ count: count() })
    .from(merit)
    .where(like(merit.retryKey, "event:1:attendee:%"));
  expect(stored).toEqual([{ count: 101 }]);

  const [award] = awards;
  if (!award) throw new Error("no awards built");
  const repeated = await saveAwards(db, [
    { ...award, retryKey: "manual:repeated", points: 1 },
    { ...award, retryKey: "manual:repeated", points: -2 },
  ]);
  expect(repeated.map((row) => row.points)).toEqual([1]);
});

test("totals, summary and history mix legacy rows without points and saved awards, with a demerit and a zero-point award", async () => {
  const { db } = database;
  const [staff, dana] = await db
    .insert(user)
    .values([buildUser(), buildUser({ discordNickname: "" })])
    .returning();
  if (!staff || !dana) throw new Error("users not inserted");
  const types = await db.select().from(meritType);
  const typeId = (code: string) => types.find((t) => t.code === code)?.id ?? 0;
  const [op] = await db
    .insert(event)
    .values(
      buildEvent({
        hostUserId: staff.id,
        eventTierId:
          (await db.select({ id: eventTier.id }).from(eventTier))[0]?.id ?? 0,
      }),
    )
    .returning();
  await db.insert(merit).values([
    buildAward({
      userId: dana.id,
      awardedByUserId: staff.id,
      meritTypeId: typeId("TESSERARIUS_MERIT"),
    }),
    buildAward({
      userId: dana.id,
      awardedByUserId: staff.id,
      meritTypeId: typeId("TESSERARIUS_MERIT"),
    }),
    buildAward({
      userId: dana.id,
      awardedByUserId: dana.id,
      meritTypeId: typeId("DEMERIT"),
    }),
  ]);
  const saved = (code: string, points: number, key: string) => ({
    userId: dana.id,
    awardedByUserId: staff.id,
    meritTypeId: typeId(code),
    points,
    source: "MANUAL" as const,
    retryKey: key,
    eventSessionId: op?.id ?? null,
  });
  await saveAwards(db, [
    saved("COMMANDER_MERIT", 3, "manual:901"),
    saved("TIER_0", 0, "manual:902"),
    saved("DEMERIT", -2, "manual:903"),
  ]);

  expect(await meritTotals(db, [dana.discordUserId])).toEqual(
    new Map([[dana.discordUserId, 8]]),
  );
  expect(await meritSummary(db, dana.discordUserId)).toEqual({
    total: 8,
    awards: 6,
    events: 1,
  });
  expect(await meritSummary(db, staff.discordUserId)).toEqual({
    total: 0,
    awards: 0,
    events: 0,
  });
  const history = await meritHistory(db, dana.discordUserId, {
    offset: 0,
    limit: 10,
  });
  expect(history.map((entry) => entry.points)).toEqual([-2, 0, 3, -1, 4, 4]);
  expect(history.find((e) => e.points === -1)?.awardedByName).toBe(
    dana.discordUsername,
  );
  expect(history.find((e) => e.points === 3)?.event?.id).toBe(op?.id);
});
