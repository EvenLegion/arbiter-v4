import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { readSteps } from "../../actions/steps.ts";
import { badgeRoleEnvName } from "../../config.ts";
import { action, merit, meritType, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { createTestApp } from "../../testing/app.ts";
import { buildMember, snowflake } from "../../testing/fixtures.ts";
import { TIERS } from "../rank/policy.ts";
import { ensureUsers } from "../members/store.ts";
import { giveMerit, REPLACED_TARGET } from "./actions.ts";
import { saveAwards } from "./store.ts";

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("running merit.give twice with the same action ID leaves one award and records one DM, in 8 statements plus one to confirm a badge change", async () => {
  const staff = buildMember();
  const target = buildMember();
  const aesRole = snowflake(7_000);
  const argentumRole = snowflake(7_001);
  const discord = new FakeDiscord({ members: [staff, target] });
  const bot = await createTestApp({
    db: database.db,
    discord,
    env: {
      [badgeRoleEnvName(TIERS[3]!)]: aesRole,
      [badgeRoleEnvName(TIERS[6]!)]: argentumRole,
    },
  });
  const give = (memberId: string) =>
    bot.app.actions
      .submit(
        giveMerit.kind,
        { member: memberId, type: "TESSERARIUS_MERIT", reason: " Logistics " },
        { source: "command", actorDiscordUserId: staff.userId },
      )
      .then((row) => row!);
  const load = async (id: number) => {
    const [row] = await database.db
      .select()
      .from(action)
      .where(eq(action.id, id));
    return row!;
  };

  const before = database.db.statements();
  const clean = await give(staff.userId);
  await bot.app.actions.drain();
  const drainClaim = 1;
  const badgeConfirmation = 1;
  expect(
    database.db.statements() - before - drainClaim - badgeConfirmation,
  ).toBeLessThanOrEqual(8);
  expect(await load(clean.id)).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: `+4 to <@${staff.userId}> (total 4)` },
  });

  discord.failNext("addRole", new DiscordError("unavailable"));
  const row = await give(target.userId);
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "QUEUED", attempts: 1 });
  const later = await give(target.userId);
  await bot.app.actions.drain();
  expect(await load(later.id)).toMatchObject({
    status: "SUCCEEDED",
    report: { headline: `+4 to <@${target.userId}> (total 8)` },
  });

  bot.clock.advance(5_000);
  await bot.app.actions.drain();

  const { save: _, ...withoutSave } = readSteps((await load(row.id)).steps);
  await database.db
    .update(action)
    .set({ status: "QUEUED", steps: withoutSave, runAt: bot.clock.now() })
    .where(eq(action.id, row.id));
  await bot.app.actions.drain();
  bot.stop();

  expect(await load(row.id)).toMatchObject({
    status: "SUCCEEDED",
    steps: { save: { status: "done" }, dm: { status: "done" } },
  });
  const awards = await database.db
    .select({ award: merit })
    .from(merit)
    .innerJoin(user, eq(user.id, merit.userId))
    .where(eq(user.discordUserId, target.userId));
  expect(
    awards
      .map(({ award }) => award)
      .filter((award) => award.retryKey === `manual:${row.id}`),
  ).toMatchObject([{ points: 4, source: "MANUAL", reason: "Logistics" }]);
  expect(awards).toHaveLength(2);
  const toTarget = discord.calls.filter(
    (call) => call.args[0] === target.userId,
  );
  expect(toTarget.map((call) => [call.method, call.args[1]])).toEqual([
    ["addRole", argentumRole],
    ["sendDm", expect.anything()],
    ["sendDm", expect.anything()],
  ]);
  expect(
    discord.data.members.find((m) => m.userId === target.userId),
  ).toMatchObject({
    roleIds: [argentumRole],
  });
});

test("an award that overlaps another to the same member reports the total after both", async () => {
  const staff = buildMember();
  const target = buildMember();
  const discord = new FakeDiscord({ members: [staff, target] });
  const bot = await createTestApp({ db: database.db, discord });
  const [type] = await database.db
    .select()
    .from(meritType)
    .where(eq(meritType.code, "TESSERARIUS_MERIT"));
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const other = database.db.transaction(async (tx) => {
    const [held] = await ensureUsers(tx, [target]);
    await saveAwards(tx, [
      {
        userId: held!.id,
        awardedByUserId: held!.id,
        meritTypeId: type!.id,
        points: 4,
        source: "MANUAL",
        retryKey: `overlap:${target.userId}`,
      },
    ]);
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  const row = await bot.app.actions.submit(
    giveMerit.kind,
    { member: target.userId, type: "TESSERARIUS_MERIT" },
    { source: "command", actorDiscordUserId: staff.userId },
  );
  const drained = bot.app.actions.drain();
  for (;;) {
    const waiting = await database.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((waiting.rows[0]?.n ?? 0) > 0) break;
  }
  release.resolve();
  await other;
  await drained;
  bot.stop();

  const [stored] = await database.db
    .select({ report: action.report })
    .from(action)
    .where(eq(action.id, row!.id));
  expect(stored?.report).toMatchObject({
    headline: `+4 to <@${target.userId}> (total 8)`,
  });
});

test("a merit for a replaced account is refused and saves nothing", async () => {
  const staff = buildMember();
  const replaced = buildMember();
  const successor = buildMember();
  const discord = new FakeDiscord({ members: [staff, replaced, successor] });
  const bot = await createTestApp({ db: database.db, discord });
  const [old, next] = await ensureUsers(database.db, [replaced, successor]);
  await database.db
    .update(user)
    .set({ mergedIntoUserId: next!.id })
    .where(eq(user.id, old!.id));

  const row = await bot.app.actions.submit(
    giveMerit.kind,
    { member: replaced.userId, type: "TESSERARIUS_MERIT" },
    { source: "command", actorDiscordUserId: staff.userId },
  );
  await bot.app.actions.drain();

  const [done] = await database.db
    .select({ status: action.status, report: action.report })
    .from(action)
    .where(eq(action.id, row!.id));
  expect(done).toMatchObject({
    status: "FAILED",
    report: { headline: REPLACED_TARGET.join(" ") },
  });
  const awards = await database.db
    .select({ id: merit.id })
    .from(merit)
    .where(eq(merit.userId, next!.id));
  expect(awards).toEqual([]);
  bot.stop();
});
