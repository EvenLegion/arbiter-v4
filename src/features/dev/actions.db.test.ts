import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  action,
  division,
  divisionMembership,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp } from "../../testing/app.ts";
import { buildMember, testRoleId } from "../../testing/fixtures.ts";
import { syncDivisions } from "../divisions/actions.ts";
import { ensureUsers } from "../members/store.ts";
import { NOT_STORED } from "../nicknames/view.ts";
import { syncMembers, transformNicknames } from "./actions.ts";

const COUNT = 40;

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("dev.members-sync saves 40 members and sets 20 nicknames without doubling a prefix in at most 17 statements, and a second run in at most 11", async () => {
  const roleIds = [testRoleId("LGN")];
  const members = Array.from({ length: COUNT }, (_, n) =>
    buildMember({
      roleIds,
      nickname: n % 2 === 0 ? `LGN | Pilot${n}` : null,
      globalName: `Pilot${n}`,
    }),
  );
  const discord = new FakeDiscord({ members });
  const bot = await createTestApp({ db: database.db, discord });
  const run = async () => {
    const before = database.db.statements();
    const row = await bot.app.actions.submit(
      syncMembers.kind,
      {},
      { source: "command", actorDiscordUserId: members[0]!.userId },
    );
    await bot.app.actions.drain();
    const used = database.db.statements() - before;
    const [done] = await database.db
      .select()
      .from(action)
      .where(eq(action.id, row!.id));
    return { used, done: done! };
  };

  const first = await run();
  expect(first.done.status).toBe("SUCCEEDED");
  expect(first.used).toBeLessThanOrEqual(17);
  const set = discord.calls.filter((call) => call.method === "setNickname");
  expect(set).toHaveLength(COUNT / 2);
  expect(discord.data.members.map((m) => m.nickname)).toEqual(
    members.map((_, n) => `LGN | Pilot${n}`),
  );
  const ids = members.map((m) => m.userId);
  const users = await database.db
    .select({ id: user.id, base: user.discordNickname })
    .from(user)
    .where(inArray(user.discordUserId, ids));
  expect(users.map((u) => u.base).toSorted()).toEqual(
    members.map((_, n) => `Pilot${n}`).toSorted(),
  );
  const memberships = await database.db
    .select()
    .from(divisionMembership)
    .where(
      inArray(
        divisionMembership.userId,
        users.map((u) => u.id),
      ),
    );
  expect(memberships).toHaveLength(COUNT);

  const second = await run();
  bot.stop();
  expect(second.done.status).toBe("SUCCEEDED");
  expect(second.used).toBeLessThanOrEqual(11);
  expect(discord.calls.filter((c) => c.method === "setNickname")).toHaveLength(
    COUNT / 2,
  );
});

test("division.sync brings memberships back in line with roles and changes no nickname", async () => {
  const navy = buildMember({ roleIds: [testRoleId("NVY")] });
  const left = buildMember({ roleIds: [] });
  const discord = new FakeDiscord({ members: [navy, left] });
  const bot = await createTestApp({ db: database.db, discord });
  const [stale] = await ensureUsers(database.db, [left]);
  const [marines] = await database.db
    .select({ id: division.id })
    .from(division)
    .where(eq(division.code, "MRN"));
  await database.db
    .insert(divisionMembership)
    .values({ userId: stale!.id, divisionId: marines!.id });
  const row = await bot.app.actions.submit(
    syncDivisions.kind,
    {},
    { source: "command", actorDiscordUserId: navy.userId },
  );
  await bot.app.actions.drain();
  bot.stop();
  const [done] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, row!.id));
  expect(done?.status).toBe("SUCCEEDED");
  const held = await database.db
    .select({ discordUserId: user.discordUserId, code: division.code })
    .from(divisionMembership)
    .innerJoin(user, eq(user.id, divisionMembership.userId))
    .innerJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(inArray(user.discordUserId, [navy.userId, left.userId]));
  expect(held).toEqual([{ discordUserId: navy.userId, code: "NVY" }]);
  expect(discord.calls.map((call) => call.method)).not.toContain("setNickname");
});

test("a nickname transform for one member with no user row is refused on apply", async () => {
  const stranger = buildMember();
  const discord = new FakeDiscord({ members: [stranger] });
  const bot = await createTestApp({ db: database.db, discord });
  const row = await bot.app.actions.submit(
    transformNicknames.kind,
    { action: "reset", member: stranger.userId },
    { source: "command", actorDiscordUserId: stranger.userId },
  );
  await bot.app.actions.drain();
  bot.stop();
  const [done] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, row!.id));
  expect(done).toMatchObject({
    status: "FAILED",
    report: { headline: NOT_STORED },
  });
});

test("division.sync resumed after its first commit checks the roles again and stores the division Discord shows now", async () => {
  const member = buildMember({ roleIds: [testRoleId("NVY")] });
  const discord = new FakeDiscord({ members: [member] });
  const bot = await createTestApp({ db: database.db, discord });
  const first = await bot.app.actions.submit(
    syncDivisions.kind,
    {},
    { source: "system" },
  );
  await bot.app.actions.drain();
  const [done] = await database.db
    .select({ steps: action.steps })
    .from(action)
    .where(eq(action.id, first!.id));
  const members: unknown = Reflect.get(Object(done!.steps), "members");
  discord.data.members[0] = { ...member, roleIds: [testRoleId("MRN")] };
  const [resumed] = await database.db
    .insert(action)
    .values({
      kind: syncDivisions.kind,
      payload: {},
      source: "system",
      status: "QUEUED",
      runAt: bot.clock.now(),
      steps: { members },
    })
    .returning({ id: action.id });
  await bot.app.actions.drain();
  bot.stop();
  const [ended] = await database.db
    .select({ status: action.status })
    .from(action)
    .where(eq(action.id, resumed!.id));
  expect(ended?.status).toBe("SUCCEEDED");
  const held = await database.db
    .select({ code: division.code })
    .from(divisionMembership)
    .innerJoin(user, eq(user.id, divisionMembership.userId))
    .innerJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(eq(user.discordUserId, member.userId));
  expect(held).toEqual([{ code: "MRN" }]);
});
