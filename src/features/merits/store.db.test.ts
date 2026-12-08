import { afterAll, beforeAll, expect, test } from "vitest";
import { merit, meritType, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildAward, buildUser } from "../../testing/fixtures.ts";
import { meritTotals } from "./store.ts";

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
