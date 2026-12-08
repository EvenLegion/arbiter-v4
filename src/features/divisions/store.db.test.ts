import { afterAll, beforeAll, expect, test } from "vitest";
import {
  division,
  divisionMembership,
  merit,
  meritType,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildAward, buildUser } from "../../testing/fixtures.ts";
import { TIERS } from "../rank/policy.ts";
import { BREAKDOWN_COLUMNS } from "./policy.ts";
import { breakdownByDivision } from "./store.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("the breakdown counts members per tier and division in one statement", async () => {
  const { db } = database;
  const users = await db
    .insert(user)
    .values(Array.from({ length: 7 }, () => buildUser()))
    .returning();
  const [staff, both, navy, demerited, unmerited, initiate, top] = users;
  if (
    !staff ||
    !both ||
    !navy ||
    !demerited ||
    !unmerited ||
    !initiate ||
    !top
  ) {
    throw new Error("users not inserted");
  }
  const divisions = await db.select().from(division);
  const types = await db.select().from(meritType);
  const divisionId = (code: string) =>
    divisions.find((d) => d.code === code)?.id ?? 0;
  const typeId = (code: string) => types.find((t) => t.code === code)?.id ?? 0;
  const award = (userId: string, code: string, points?: number) =>
    buildAward(
      { userId, awardedByUserId: staff.id, meritTypeId: typeId(code) },
      points === undefined ? {} : { points },
    );
  await db
    .insert(merit)
    .values([
      award(both.id, "TIER_3"),
      award(navy.id, "TIER_3"),
      award(navy.id, "TRAINING", 5),
      award(demerited.id, "DEMERIT"),
      award(initiate.id, "TIER_3"),
      award(top.id, "COMMANDER_MERIT", 1000),
    ]);
  const member = (userId: string, code: string) => ({
    userId,
    divisionId: divisionId(code),
  });
  await db
    .insert(divisionMembership)
    .values([
      member(both.id, "LGN"),
      member(both.id, "RES"),
      member(navy.id, "NVY"),
      member(navy.id, "NVY-L"),
      member(navy.id, "INT"),
      member(demerited.id, "CENT"),
      member(unmerited.id, "MRN"),
      member(initiate.id, "INT"),
      member(top.id, "SUP"),
      member(top.id, "OPT"),
    ]);

  const before = db.statements();
  const breakdown = await breakdownByDivision(db);
  expect(db.statements() - before).toBe(1);

  const expected = TIERS.map(() => BREAKDOWN_COLUMNS.map(() => 0));
  const set = (tier: number, labels: string[]) => {
    for (const label of labels) {
      const index = BREAKDOWN_COLUMNS.findIndex((c) => c.label === label);
      const row = expected[tier - 1];
      if (row === undefined || index < 0) throw new Error(label);
      row[index] = 1;
    }
  };
  set(3, ["LGN/RES", "LGN", "RES"]);
  set(7, ["NVY", "NVY-L"]);
  set(36, ["OPT", "SUP"]);
  expect(breakdown).toEqual(expected);
});
