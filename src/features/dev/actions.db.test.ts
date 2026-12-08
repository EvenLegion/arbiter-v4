import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { action, divisionMembership, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp } from "../../testing/app.ts";
import { buildMember, testRoleId } from "../../testing/fixtures.ts";
import { syncMembers } from "./actions.ts";

const COUNT = 40;

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("dev.members-sync saves 40 members and sets 20 nicknames without doubling a prefix in at most 15 statements, and a second run in at most 7", async () => {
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
  expect(first.used).toBeLessThanOrEqual(15);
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
  expect(second.used).toBeLessThanOrEqual(7);
  expect(discord.calls.filter((c) => c.method === "setNickname")).toHaveLength(
    COUNT / 2,
  );
});
