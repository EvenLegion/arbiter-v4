import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { UserError } from "../../actions/errors.ts";
import type { Db } from "../../db/client.ts";
import {
  apiIntegration,
  division,
  divisionMembership,
  event,
  eventChannel,
  eventParticipantStat,
  eventReviewDecision,
  eventTier,
  merit,
  meritType,
  nameChangeRequest,
  user,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp } from "../../testing/app.ts";
import {
  buildAward,
  buildEvent,
  buildMember,
  buildUser,
  snowflake,
} from "../../testing/fixtures.ts";
import { meritTotals } from "../merits/store.ts";
import {
  previewReplacement,
  replaceAccount,
  replaceWithNewAccount,
  USER_REFERENCES,
  type ReplacementPair,
} from "./store.ts";

let database: TestDatabase;
const now = new Date("2026-12-08T12:00:00.000Z");

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

async function unhandledUserReferences(db: Db): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    select replace(c.conrelid::regclass::text, '"', '') || '.' || a.attname as name
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
    where c.contype = 'f' and c.confrelid = '"User"'::regclass`);
  const known = new Set<string>([
    ...USER_REFERENCES.handled,
    ...USER_REFERENCES.leftAlone,
  ]);
  return rows.map((row) => row.name).filter((name) => !known.has(name));
}

test("every foreign key to User.id is handled or left alone on purpose", async () => {
  const { db } = database;
  expect(await unhandledUserReferences(db)).toEqual([]);
  await db.execute(
    sql`create table "Stray" ("ownerId" text references "User" ("id"))`,
  );
  expect(await unhandledUserReferences(db)).toEqual(["Stray.ownerId"]);
  await db.execute(sql`drop table "Stray"`);
});

const stat = (eventSessionId: number, userId: string, seconds: number) => ({
  eventSessionId,
  userId,
  attendedSeconds: seconds,
});

async function seedPair(db: Db) {
  const [staff, old, next] = await db
    .insert(user)
    .values([
      buildUser(),
      buildUser({ discordNickname: "Marcus" }),
      buildUser({ discordNickname: "Marcus2" }),
    ])
    .returning();
  if (!staff || !old || !next) throw new Error("users not inserted");
  const [tier] = await db.select().from(eventTier).limit(1);
  const types = await db.select().from(meritType);
  const typeId = (code: string) => types.find((t) => t.code === code)?.id ?? 0;
  const finalized = (hostUserId: string) =>
    buildEvent(
      { hostUserId, eventTierId: tier?.id ?? 0 },
      { state: "FINALIZED_WITH_MERITS", reviewFinalizedByUserId: old.id },
    );
  const events = await db
    .insert(event)
    .values([finalized(staff.id), finalized(old.id), finalized(staff.id)])
    .returning();
  const [shared, hosted, other] = events.map((e) => e.id);
  if (!shared || !hosted || !other) throw new Error("events not inserted");
  const award = (userId: string, code: string, eventSessionId?: number) =>
    buildAward(
      { userId, awardedByUserId: staff.id, meritTypeId: typeId(code) },
      { eventSessionId: eventSessionId ?? null },
    );
  await db
    .insert(merit)
    .values([
      award(old.id, "TIER_1", shared),
      award(old.id, "TRAINING"),
      award(next.id, "TIER_1", shared),
      award(next.id, "TIER_2", other),
      { ...award(staff.id, "COMMANDER_MERIT"), awardedByUserId: old.id },
    ]);
  await db
    .insert(eventParticipantStat)
    .values([
      stat(shared, old.id, 1200),
      stat(shared, next.id, 900),
      stat(hosted, old.id, 600),
      stat(other, old.id, 300),
      stat(other, next.id, 500),
    ]);
  await db.insert(eventReviewDecision).values([
    { eventSessionId: shared, targetUserId: old.id, decision: "MERIT" },
    { eventSessionId: shared, targetUserId: next.id, decision: "NO_MERIT" },
    { eventSessionId: hosted, targetUserId: old.id, decision: "NO_MERIT" },
    { eventSessionId: other, targetUserId: old.id, decision: "NO_MERIT" },
    { eventSessionId: other, targetUserId: next.id, decision: "MERIT" },
  ]);
  const divisions = await db.select({ id: division.id }).from(division);
  const [x, y, z] = divisions.map((d) => d.id);
  if (!x || !y || !z) throw new Error("divisions not seeded");
  await db.insert(divisionMembership).values([
    { userId: old.id, divisionId: x },
    { userId: old.id, divisionId: y },
    { userId: next.id, divisionId: y },
    { userId: next.id, divisionId: z },
  ]);
  const request = { currentName: "a", requestedName: "b", reason: "c" };
  await db.insert(nameChangeRequest).values([
    { ...request, requesterUserId: old.id, reviewerUserId: staff.id },
    { ...request, requesterUserId: staff.id, reviewerUserId: old.id },
    { ...request, requesterUserId: next.id },
  ]);
  await db.insert(eventChannel).values({
    eventSessionId: shared,
    channelId: snowflake(700_000 + shared),
    kind: "PARENT_VC",
    addedByUserId: old.id,
  });
  await db.insert(apiIntegration).values({
    name: `Integration ${old.id}`,
    nameKey: old.id,
    purpose: "test",
    createdByUserId: old.id,
    updatedByUserId: old.id,
  });
  const pair: ReplacementPair = {
    oldDiscordUserId: old.discordUserId,
    newDiscordUserId: next.discordUserId,
  };
  return { staff, old, next, pair, events: { shared, hosted, other }, x, y, z };
}

test("an overlapping history moves to the new user: totals add up, both attendance awards stay, stats, decisions and memberships follow the rules", async () => {
  const { db } = database;
  const { old, next, pair, events, x, y, z } = await seedPair(db);
  const ids = [old.discordUserId, next.discordUserId];
  const before = await meritTotals(db, ids);
  const earlier = new Date("2026-01-01T00:00:00.000Z");
  const [chained] = await db
    .insert(user)
    .values(buildUser({ mergedIntoUserId: old.id, mergedAt: earlier }))
    .returning();

  const preview = await previewReplacement(db, pair);
  const counts = { nameChanges: 2, awards: 3, events: 3, eventChannels: 1 };
  expect(preview).toEqual({
    blockers: [],
    alreadyReplaced: false,
    counts: { ...counts, memberships: 2, attendance: 3, decisions: 3 },
    overlaps: {
      memberships: 1,
      attendance: 2,
      decisions: 2,
      pendingNames: true,
      awardEvents: [{ id: events.shared, name: expect.any(String) }],
    },
    copiedNickname: "Marcus",
  });
  expect(await db.transaction((tx) => replaceAccount(tx, pair, now))).toEqual({
    kind: "replaced",
    counts: preview.counts,
    copiedNickname: "Marcus",
  });

  const after = await meritTotals(db, ids);
  expect([...after]).toEqual([
    [next.discordUserId, [...before.values()].reduce((a, b) => a + b, 0)],
  ]);
  const left = await previewReplacement(db, pair);
  expect(left.alreadyReplaced).toBe(true);
  expect(Object.values(left.counts)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(
    await db
      .select({ userId: merit.userId })
      .from(merit)
      .where(eq(merit.eventSessionId, events.shared)),
  ).toEqual([{ userId: next.id }, { userId: next.id }]);
  expect(
    await db
      .select({
        event: eventParticipantStat.eventSessionId,
        seconds: eventParticipantStat.attendedSeconds,
      })
      .from(eventParticipantStat)
      .where(eq(eventParticipantStat.userId, next.id))
      .orderBy(eventParticipantStat.eventSessionId),
  ).toEqual([
    { event: events.shared, seconds: 1200 },
    { event: events.hosted, seconds: 600 },
    { event: events.other, seconds: 500 },
  ]);
  expect(
    await db
      .select({
        event: eventReviewDecision.eventSessionId,
        decision: eventReviewDecision.decision,
      })
      .from(eventReviewDecision)
      .where(eq(eventReviewDecision.targetUserId, next.id))
      .orderBy(eventReviewDecision.eventSessionId),
  ).toEqual([
    { event: events.shared, decision: "MERIT" },
    { event: events.hosted, decision: "NO_MERIT" },
    { event: events.other, decision: "MERIT" },
  ]);
  const memberships = await db
    .select({ id: divisionMembership.divisionId })
    .from(divisionMembership)
    .where(eq(divisionMembership.userId, next.id));
  expect(memberships.map((m) => m.id).toSorted((a, b) => a - b)).toEqual(
    [x, y, z].toSorted((a, b) => a - b),
  );

  const users = await db
    .select()
    .from(user)
    .where(inArray(user.id, [old.id, next.id]))
    .orderBy(user.discordUserId);
  expect(users).toMatchObject([
    { mergedIntoUserId: next.id, mergedAt: now, discordNickname: "Marcus" },
    { mergedIntoUserId: null, mergedAt: null, discordNickname: "Marcus" },
  ]);
  const [rechained] = await db
    .select()
    .from(user)
    .where(eq(user.id, chained?.id ?? ""));
  expect(rechained).toMatchObject({
    mergedIntoUserId: next.id,
    mergedAt: earlier,
  });
  const [integration] = await db
    .select()
    .from(apiIntegration)
    .where(eq(apiIntegration.nameKey, old.id));
  expect(integration?.createdByUserId).toBe(old.id);
});

async function untilWaitingOnLock(db: Db): Promise<void> {
  const { rows } = await db.execute(sql`
    select 1 from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`);
  if (rows.length === 0) await untilWaitingOnLock(db);
}

test("a replacement is one transaction of at most 15 statements, each blocker refuses, and a rerun moves only awards written since", async () => {
  const { db } = database;
  const { staff, old, next, pair } = await seedPair(db);
  const replace = (p: ReplacementPair) =>
    db.transaction((tx) => replaceAccount(tx, p, now));
  const mergeInto = (id: string, into: string | null) =>
    db.update(user).set({ mergedIntoUserId: into }).where(eq(user.id, id));
  const refuses = async (kind: string, refused: ReplacementPair) => {
    expect((await previewReplacement(db, refused)).blockers).toContainEqual(
      expect.objectContaining({ kind }),
    );
    const statements = db.statements();
    await expect(replace(refused)).rejects.toThrow(UserError);
    expect(db.statements() - statements).toBeLessThanOrEqual(2);
  };
  const [tier] = await db.select().from(eventTier).limit(1);
  const [active, reviewing] = await db
    .insert(event)
    .values([
      buildEvent(
        { hostUserId: staff.id, eventTierId: tier?.id ?? 0 },
        { state: "ACTIVE" },
      ),
      buildEvent(
        { hostUserId: old.id, eventTierId: tier?.id ?? 0 },
        { state: "ENDED_PENDING_REVIEW" },
      ),
    ])
    .returning();
  if (!active || !reviewing) throw new Error("events not inserted");
  const attend = { eventSessionId: active.id, userId: next.id };

  await refuses("same_user", { ...pair, newDiscordUserId: old.discordUserId });
  await refuses("old_missing", { ...pair, oldDiscordUserId: snowflake(1e7) });
  await mergeInto(old.id, staff.id);
  await refuses("old_merged_elsewhere", pair);
  await mergeInto(old.id, null);
  await mergeInto(next.id, staff.id);
  await refuses("new_merged", pair);
  await mergeInto(next.id, null);
  await refuses("in_event", pair);
  await db
    .update(event)
    .set({ state: "FINALIZED_NO_MERITS" })
    .where(eq(event.id, reviewing.id));

  const committing = Promise.withResolvers<void>();
  const inserted = Promise.withResolvers<void>();
  const writer = db.transaction(async (tx) => {
    await tx.insert(eventParticipantStat).values(attend);
    inserted.resolve();
    await committing.promise;
  });
  await inserted.promise;
  const racing = replace(pair);
  await untilWaitingOnLock(db);
  committing.resolve();
  await writer;
  await expect(racing).rejects.toThrow(UserError);
  await db
    .delete(eventParticipantStat)
    .where(eq(eventParticipantStat.eventSessionId, active.id));

  let statements = db.statements();
  expect(await replace(pair)).toMatchObject({ kind: "replaced" });
  expect(db.statements() - statements).toBeLessThanOrEqual(15);

  await db.insert(eventParticipantStat).values(attend);
  const [type] = await db.select().from(meritType).limit(1);
  const [stranded] = await db
    .insert(merit)
    .values(
      buildAward({
        userId: old.id,
        awardedByUserId: staff.id,
        meritTypeId: type?.id ?? 0,
      }),
    )
    .returning();
  expect(await previewReplacement(db, pair)).toMatchObject({
    alreadyReplaced: true,
    blockers: [],
    counts: { awards: 1, memberships: 0 },
  });
  statements = db.statements();
  expect(await replace(pair)).toMatchObject({
    kind: "already_replaced",
    counts: { awards: 1, nameChanges: 0 },
  });
  expect(db.statements() - statements).toBe(2);
  const [moved] = await db
    .select({ userId: merit.userId })
    .from(merit)
    .where(eq(merit.id, stranded?.id ?? 0));
  expect(moved).toEqual({ userId: next.id });
  expect(await replace(pair)).toMatchObject({ counts: { awards: 0 } });
});

test("replacing an account that has left gives the new account its division roles, so the moved memberships stay", async () => {
  const { db } = database;
  const [marines, navy] = await db
    .select({ id: division.id, name: division.name })
    .from(division)
    .where(inArray(division.code, ["MRN", "NVY"]))
    .orderBy(division.code);
  const roleIds = [snowflake(880_001), snowflake(880_002)];
  for (const [index, row] of [marines!, navy!].entries()) {
    await db
      .update(division)
      .set({ discordRoleId: roleIds[index]! })
      .where(eq(division.id, row.id));
  }
  const newcomer = buildMember();
  const [old] = await db.insert(user).values(buildUser()).returning();
  await db
    .insert(divisionMembership)
    .values(
      [navy!, marines!].map((d) => ({ userId: old!.id, divisionId: d.id })),
    );
  const roles = [marines!, navy!].map((d, index) => ({
    id: roleIds[index]!,
    name: d.name,
    position: 1,
    manageable: true,
    managed: false,
  }));
  const discord = new FakeDiscord({ members: [newcomer], roles });
  const bot = await createTestApp({ db, discord });

  await bot.app.actions.submit(
    "member.replace",
    { args: [old!.discordUserId, newcomer.userId], messageId: "1" },
    { source: "button", actorDiscordUserId: newcomer.userId },
  );
  await bot.app.actions.drain();

  const added = discord.calls.filter((call) => call.method === "addRole");
  expect(added.map((call) => call.args[1])).toEqual(
    expect.arrayContaining(roleIds),
  );
  expect(added).toHaveLength(2);
  const kept = await db
    .select({ divisionId: divisionMembership.divisionId })
    .from(divisionMembership)
    .innerJoin(user, eq(user.id, divisionMembership.userId))
    .where(eq(user.discordUserId, newcomer.userId));
  expect(kept.map((row) => row.divisionId)).toEqual(
    expect.arrayContaining([navy!.id, marines!.id]),
  );
  expect(kept).toHaveLength(2);
  bot.stop();
});

const lock = (tx: Pick<Db, "select">) => tx.select({ id: user.id }).from(user);

test("a replacement locks both accounts before it saves the new account's row", async () => {
  const { db } = database;
  const [first, second] = [randomUUID(), randomUUID()].toSorted();
  const [old, next] = await db
    .insert(user)
    .values([buildUser({ id: first }), buildUser({ id: second })])
    .returning();
  const pair = {
    oldDiscordUserId: old!.discordUserId,
    newDiscordUserId: next!.discordUserId,
  };
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holder = db.transaction(async (tx) => {
    await lock(tx).where(eq(user.id, old!.id)).for("update");
    held.resolve();
    await release.promise;
  });
  await held.promise;
  const profile = buildMember({ userId: next!.discordUserId });
  const replacing = db.transaction((tx) =>
    replaceWithNewAccount(tx, pair, profile, now),
  );
  await untilWaitingOnLock(db);
  const free = await db
    .transaction((tx) =>
      lock(tx).where(eq(user.id, next!.id)).for("update", { noWait: true }),
    )
    .finally(() => release.resolve());
  expect(free).toHaveLength(1);
  await holder;
  expect((await replacing).kind).toBe("replaced");
});
