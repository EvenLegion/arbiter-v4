import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { division, divisionMembership, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildUser } from "../../testing/fixtures.ts";
import { syncUsers } from "./store.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("syncUsers reads every stored user with their divisions in one statement", async () => {
  const { db } = database;
  const [two, none, replaced] = await db
    .insert(user)
    .values([buildUser(), buildUser(), buildUser()])
    .returning();
  if (!two || !none || !replaced) throw new Error("users not inserted");
  await db
    .update(user)
    .set({ mergedIntoUserId: two.id })
    .where(inArray(user.id, [replaced.id]));
  const divisions = await db
    .select({ id: division.id, code: division.code })
    .from(division)
    .where(inArray(division.code, ["LGN", "NVY"]));
  await db
    .insert(divisionMembership)
    .values(divisions.map((d) => ({ userId: two.id, divisionId: d.id })));

  for (let run = 0; run < 2; run += 1) {
    const before = db.statements();
    const users = await syncUsers(db);
    expect(db.statements() - before).toBe(1);
    const byId = new Map(users.map((u) => [u.userId, u]));
    expect(users).toHaveLength(3);
    expect(
      byId
        .get(two.discordUserId)
        ?.divisions.map((d) => d.code)
        .toSorted(),
    ).toEqual(["LGN", "NVY"]);
    expect(byId.get(none.discordUserId)).toEqual({
      userId: none.discordUserId,
      username: none.discordUsername,
      baseNickname: none.discordNickname,
      replaced: false,
      divisions: [],
    });
    expect(byId.get(replaced.discordUserId)?.replaced).toBe(true);
  }

  const before = db.statements();
  const one = await syncUsers(db, [two.discordUserId]);
  expect(db.statements() - before).toBe(1);
  expect(one.map((u) => u.userId)).toEqual([two.discordUserId]);
  expect(await syncUsers(db, [])).toEqual([]);
});
