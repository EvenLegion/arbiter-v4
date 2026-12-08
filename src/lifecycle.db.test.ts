import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { badgeRoleEnvName } from "./config.ts";
import { action, event, merit, user } from "./db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./db/testing/test-database.ts";
import { FakeDiscord } from "./discord/fake.ts";
import type { Member } from "./discord/port.ts";
import { meritTotals } from "./features/merits/store.ts";
import { tierFor, TIERS } from "./features/rank/policy.ts";
import { createTestApp, type TestApp } from "./testing/app.ts";
import { buildMember, snowflake } from "./testing/fixtures.ts";

const MINUTE = 60_000;
const VOICE = snowflake(990_001);
const FERRUM = [snowflake(990_011), snowflake(990_012), snowflake(990_013)];

const host = buildMember();
const [stayed, overridden, late] = [
  buildMember(),
  buildMember(),
  buildMember(),
];
const everyone = [host, stayed, overridden, late];

let database: TestDatabase;
let bot: TestApp;

beforeAll(async () => {
  database = await createTestDatabase();
  const discord = new FakeDiscord({
    members: everyone.map((member) => ({ ...member })),
    voiceChannels: [{ id: VOICE, name: "Voice", parentId: null }],
  });
  const env = Object.fromEntries(
    FERRUM.map((roleId, i) => [badgeRoleEnvName(TIERS[i]!), roleId]),
  );
  bot = await createTestApp({ db: database.db, discord, env });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

async function run(
  kind: string,
  input: object,
  source: "command" | "button" = "button",
) {
  const row = await bot.app.actions.submit(kind, input, {
    source,
    actorDiscordUserId: host.userId,
  });
  await bot.app.actions.drain();
  const [done] = await database.db
    .select({ status: action.status, report: action.report })
    .from(action)
    .where(eq(action.id, row!.id));
  return done!;
}

const press = (kind: string, ...args: string[]) =>
  run(kind, { args, messageId: "1" });

async function tick(present: readonly Member[]) {
  bot.discord.data.voice[VOICE] = [...present];
  bot.clock.advance(MINUTE);
  await bot.tracker.check();
}

const awards = (eventId: number) =>
  database.db
    .select({
      discordUserId: user.discordUserId,
      points: merit.points,
      source: merit.source,
    })
    .from(merit)
    .innerJoin(user, eq(user.id, merit.userId))
    .where(eq(merit.eventSessionId, eventId));

const badgeOf = (member: Member) =>
  bot.discord.data.members
    .find((m) => m.userId === member.userId)!
    .roleIds.filter((id) => FERRUM.includes(id));

test("an event from setup to finalize awards the members it should and moves their ranks", async () => {
  bot.discord.data.voice[VOICE] = [host];
  const setup = { tier: "TIER_1", name: "Lifecycle Op", expected_duration: 60 };
  expect(await run("event.setup", setup, "command")).toMatchObject({
    status: "SUCCEEDED",
  });
  const [created] = await database.db
    .select({ id: event.id })
    .from(event)
    .where(eq(event.name, "Lifecycle Op"));
  const eventId = String(created!.id);

  expect(await press("event.start", eventId)).toMatchObject({
    status: "SUCCEEDED",
  });
  await bot.tracker.reload();
  await tick([host, stayed, overridden]);
  await tick([host, stayed, overridden, late]);
  await tick([host, stayed, overridden]);

  expect(await press("event.end", eventId)).toMatchObject({
    status: "SUCCEEDED",
  });
  const [target] = await database.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.discordUserId, overridden.userId));
  expect(
    await press("review.decide", eventId, target!.id, "NO_MERIT", "1"),
  ).toMatchObject({ status: "SUCCEEDED" });
  expect(await press("event.finalize", eventId, "with")).toMatchObject({
    status: "SUCCEEDED",
  });

  const [ended] = await database.db
    .select({ state: event.state })
    .from(event)
    .where(eq(event.id, created!.id));
  expect(ended?.state).toBe("FINALIZED_WITH_MERITS");
  expect(await awards(created!.id)).toEqual(
    expect.arrayContaining([
      { discordUserId: host.userId, points: 1, source: "ATTENDANCE" },
      { discordUserId: host.userId, points: 2, source: "HOST" },
      { discordUserId: stayed.userId, points: 1, source: "ATTENDANCE" },
    ]),
  );
  expect(await awards(created!.id)).toHaveLength(3);

  const ids = everyone.map((member) => member.userId);
  const totals = await meritTotals(database.db, ids);
  expect(Object.fromEntries(totals)).toEqual({
    [host.userId]: 3,
    [stayed.userId]: 1,
  });
  expect(tierFor(totals.get(host.userId)!)?.label).toBe("Ferrum III");
  expect(tierFor(totals.get(stayed.userId)!)?.label).toBe("Ferrum I");
  expect(badgeOf(host)).toEqual([FERRUM[2]]);
  expect(badgeOf(stayed)).toEqual([FERRUM[0]]);
  expect(badgeOf(overridden)).toEqual([]);
  expect(badgeOf(late)).toEqual([]);
});
