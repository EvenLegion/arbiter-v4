import { eq } from "drizzle-orm";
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
import { DiscordError } from "../../discord/port.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildMember } from "../../testing/fixtures.ts";
import { memberEventAction } from "./actions.ts";
import { createEchoFilter } from "./echo.ts";
import { ensureUsers } from "./store.ts";

let database: TestDatabase;
let bot: TestApp;
const member = buildMember({ roleIds: [] });
const sailor = buildMember({ roleIds: [], nickname: "Sailor" });

beforeAll(async () => {
  database = await createTestDatabase();
  const discord = new FakeDiscord({ members: [member, sailor] });
  bot = await createTestApp({ db: database.db, discord });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

test("a member who rejoins with no roles loses their role-backed division rows", async () => {
  const { db } = database;
  const [stored] = await ensureUsers(db, [member]);
  const all = await db.select().from(division);
  const navy = all.find((d) => d.code === "NVY")!;
  await db
    .insert(divisionMembership)
    .values({ userId: stored!.id, divisionId: navy.id });
  await bot.memberEvent({
    type: "memberJoined",
    member,
    guildName: "Even Legion",
    joinedAt: bot.clock.now(),
  });
  await bot.app.actions.drain();
  const rows = await db
    .select({ divisionId: divisionMembership.divisionId })
    .from(divisionMembership)
    .innerJoin(user, eq(user.id, divisionMembership.userId))
    .where(eq(user.discordUserId, member.userId));
  expect(rows).toEqual([]);
});

test("a resumed /staff division add still reports the division it added", async () => {
  bot.discord.failNext("setNickname", new DiscordError("unavailable"));
  const row = await bot.app.actions.submit(
    "division.add",
    { member: sailor.userId, division: "NVY" },
    { source: "command" },
  );
  await bot.app.actions.drain();
  const [first] = await database.db
    .select({ status: action.status })
    .from(action)
    .where(eq(action.id, row!.id));
  expect(first).toEqual({ status: "QUEUED" });
  bot.clock.advance(60_000);
  await bot.app.actions.drain();
  const [done] = await database.db
    .select({
      status: action.status,
      report: action.report,
      attempts: action.attempts,
    })
    .from(action)
    .where(eq(action.id, row!.id));
  expect(done).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: expect.stringContaining("Added **Navy**") },
  });
});

test("a division added to the table after the cache loaded is found with one reload", async () => {
  const { db } = database;
  const code = "TST";
  await db.insert(division).values({
    code,
    name: "Test Division",
    kind: "NAVY",
    displayNamePrefix: code,
    showRank: false,
  });
  const before = db.statements();
  const found = await bot.app.divisions.find((list) =>
    list.find((d) => d.code === code),
  );
  expect(found?.name).toBe("Test Division");
  const missing = await bot.app.divisions.find((list) =>
    list.find((d) => d.code === "NONE"),
  );
  expect(missing).toBeUndefined();
  expect(db.statements() - before).toBe(1);
});

test("a role change submitted again under the key its event was given records one action", async () => {
  const recorded = memberEventAction(
    {
      type: "memberRolesChanged",
      member: sailor,
      added: ["900000000000000001"],
      removed: [],
    },
    createEchoFilter(bot.clock),
  );
  if (recorded === null) throw new Error("No action for the role change");
  const options = { source: "event", dedupeKey: recorded.dedupeKey } as const;
  const first = await bot.app.actions.submit(
    recorded.kind,
    recorded.input,
    options,
  );
  const again = await bot.app.actions.submit(
    recorded.kind,
    recorded.input,
    options,
  );
  expect(first).toBeDefined();
  expect(again).toBeUndefined();
  const rows = await database.db
    .select({ id: action.id })
    .from(action)
    .where(eq(action.dedupeKey, recorded.dedupeKey));
  expect(rows).toHaveLength(1);
  await bot.app.actions.drain();
});
