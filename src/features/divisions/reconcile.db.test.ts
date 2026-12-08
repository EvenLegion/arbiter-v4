import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { division, divisionMembership, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildMember, buildUser } from "../../testing/fixtures.ts";
import { applyMembershipPlan, reconcileDivisions } from "./reconcile.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("a reconcile is one transaction of multi-row statements, and a second changes nothing", async () => {
  const { db } = database;
  const all = await db.select().from(division);
  const byCode = (code: string) => {
    const found = all.find((d) => d.code === code);
    if (found?.discordRoleId == null) throw new Error(`${code} has no role`);
    return { id: found.id, discordRoleId: found.discordRoleId };
  };
  const navy = byCode("NVY");
  const marines = byCode("MRN");
  const support = byCode("SUP");
  const roleless = { id: byCode("RES").id, discordRoleId: null };
  const divisions = [navy, marines, support, roleless];

  const [kept, replaced] = await db
    .insert(user)
    .values([buildUser(), buildUser()])
    .returning();
  if (kept === undefined || replaced === undefined) throw new Error("users");
  await db
    .update(user)
    .set({ mergedIntoUserId: kept.id })
    .where(eq(user.id, replaced.id));
  await db.insert(divisionMembership).values([
    { userId: kept.id, divisionId: marines.id },
    { userId: kept.id, divisionId: roleless.id },
    { userId: replaced.id, divisionId: marines.id },
  ]);
  const members = [
    buildMember({ userId: kept.discordUserId, roleIds: [navy.discordRoleId] }),
    buildMember({
      userId: replaced.discordUserId,
      roleIds: [support.discordRoleId],
    }),
    buildMember({
      roleIds: [navy.discordRoleId, support.discordRoleId],
    }),
  ];
  const memberships = async () =>
    (
      await db
        .select({
          id: user.discordUserId,
          division: divisionMembership.divisionId,
        })
        .from(divisionMembership)
        .innerJoin(user, eq(user.id, divisionMembership.userId))
        .where(
          inArray(
            user.discordUserId,
            members.map((m) => m.userId),
          ),
        )
    )
      .map((row) => `${row.id}:${row.division}`)
      .toSorted();
  const run = async (expectedStatements: number) => {
    const before = db.statements();
    const outcome = await db.transaction((tx) =>
      reconcileDivisions(tx, divisions, members),
    );
    expect(db.statements() - before).toBe(expectedStatements);
    return outcome;
  };

  const first = await run(4);
  expect([first.add.length, first.remove.length]).toEqual([3, 1]);
  expect(first.merged).toEqual([replaced.discordUserId]);
  const joined = members[2]?.userId;
  const expected = [
    `${kept.discordUserId}:${navy.id}`,
    `${kept.discordUserId}:${roleless.id}`,
    `${replaced.discordUserId}:${marines.id}`,
    `${joined}:${navy.id}`,
    `${joined}:${support.id}`,
  ].toSorted();
  expect(await memberships()).toEqual(expected);
  await db.transaction((tx) => applyMembershipPlan(tx, first));
  expect(await memberships()).toEqual(expected);
  expect(await run(2)).toMatchObject({ add: [], remove: [] });
  expect(await memberships()).toEqual(expected);
});
