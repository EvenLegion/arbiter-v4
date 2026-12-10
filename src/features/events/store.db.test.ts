import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import {
  action,
  event,
  eventChannel,
  eventMessage,
} from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { RetryLater } from "../../actions/errors.ts";
import { DiscordError } from "../../discord/port.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildMember, snowflake } from "../../testing/fixtures.ts";
import { saveMessageId, takeOverMessage } from "./message-refs.ts";
import { pendingMessageId } from "./policy.ts";
import {
  createDraft,
  eventState,
  lockChannel,
  transitionEvent,
} from "./store.ts";
import { syncSummary } from "./messages.ts";

const host = buildMember();
const other = buildMember();
const channel = (n: number) => snowflake(700_000 + n);

let database: TestDatabase;
let bot: TestApp;
let discord: FakeDiscord;

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord({ members: [host, other] });
  bot = await createTestApp({ db: database.db, discord });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

const inVoice = (channelId: string, ...userIds: string[]) => {
  discord.data.voice = {
    [channelId]: userIds.map((userId) => buildMember({ userId })),
  };
};

const setup = (actor: string, name: string) =>
  bot.app.actions
    .submit(
      "event.setup",
      { tier: "TIER_1", name, expected_duration: 60 },
      { source: "command", actorDiscordUserId: actor },
    )
    .then((row) => row!);

const load = async (id: number) => {
  const [row] = await database.db
    .select()
    .from(action)
    .where(eq(action.id, id));
  return row!;
};

const eventsOn = (channelId: string) =>
  database.db
    .select({ id: event.id, name: event.name, state: event.state })
    .from(eventChannel)
    .innerJoin(event, eq(event.id, eventChannel.eventSessionId))
    .where(
      and(
        eq(eventChannel.channelId, channelId),
        eq(eventChannel.kind, "PARENT_VC"),
      ),
    )
    .orderBy(event.id);

const writes = (method: string) =>
  discord.calls.filter((call) => call.method === method);

test("two setups on one voice channel at once: one commits, the other is refused before any Discord call", async () => {
  const voice = channel(1);
  inVoice(voice, host.userId, other.userId);
  const release = Promise.withResolvers<void>();
  const locked = Promise.withResolvers<void>();
  const holding = database.db.transaction(async (tx) => {
    await lockChannel(tx, voice);
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  const before = discord.calls.length;
  const first = await setup(host.userId, "Night Op");
  const second = await setup(other.userId, "Day Op");
  const blocked = async () => {
    const result = await database.db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_locks where locktype = 'advisory' and not granted`,
    );
    const running = await database.db
      .select({ id: action.id })
      .from(action)
      .where(
        and(
          inArray(action.id, [first.id, second.id]),
          eq(action.status, "RUNNING"),
        ),
      );
    return running.length === 0 || (result.rows[0]?.waiting ?? 0) >= 2;
  };
  while (!(await blocked()));
  release.resolve();
  await holding;
  await bot.app.actions.drain();

  const rows = [await load(first.id), await load(second.id)];
  const statuses = rows.map((row) => row.status).toSorted();
  expect(statuses).toEqual(["FAILED", "SUCCEEDED"]);
  const [held] = await eventsOn(voice);
  expect(await eventsOn(voice)).toHaveLength(1);
  const refused = rows.find((row) => row.status === "FAILED")!;
  expect(refused.report).toMatchObject({
    headline: expect.stringContaining(
      `reserved by the event **${held!.name}**`,
    ),
  });
  const calls = discord.calls.slice(before);
  expect(calls.filter((c) => c.method === "createThread")).toHaveLength(1);
  expect(calls.filter((c) => c.method === "renameChannel")).toHaveLength(1);
});

test("cancel frees the channel, and a second cancel of the same draft is refused", async () => {
  const voice = channel(2);
  inVoice(voice, host.userId);
  const drainClaim = 1;
  let before = database.db.statements();
  const first = await setup(host.userId, "Mining Op");
  await bot.app.actions.drain();
  expect(database.db.statements() - before - drainClaim).toBe(18);
  expect(await load(first.id)).toMatchObject({ status: "SUCCEEDED" });
  const [draft] = await eventsOn(voice);

  before = database.db.statements();
  const cancel = await bot.app.actions.submit(
    "event.cancel",
    { args: [String(draft!.id)], messageId: "1" },
    { source: "button", actorDiscordUserId: host.userId },
  );
  await bot.app.actions.drain();
  expect(database.db.statements() - before - drainClaim).toBe(7);
  expect(await load(cancel!.id)).toMatchObject({ status: "SUCCEEDED" });

  const timelines = writes("sendMessage").length;
  const stale = await bot.app.actions.submit(
    "event.cancel",
    { args: [String(draft!.id)], messageId: "1" },
    { source: "button", actorDiscordUserId: other.userId },
  );
  await bot.app.actions.drain();
  expect(await load(stale!.id)).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("now, not Draft") },
  });
  expect(writes("sendMessage")).toHaveLength(timelines);
  const again = { eventId: draft!.id, from: "DRAFT", to: "CANCELLED" } as const;
  expect(await transitionEvent(database.db, again)).toBeUndefined();
  expect(await eventState(database.db, draft!.id)).toBe("CANCELLED");

  const next = await setup(host.userId, "Mining Op 2");
  await bot.app.actions.drain();
  expect(await load(next.id)).toMatchObject({ status: "SUCCEEDED" });
  expect((await eventsOn(voice)).map((e) => e.state)).toEqual([
    "CANCELLED",
    "DRAFT",
  ]);
});

test("a draft whose setup ran out of retries before posting its summary stops holding the channel", async () => {
  const voice = channel(3);
  inVoice(voice, host.userId);
  for (let n = 0; n < 5; n += 1) {
    discord.failNext("sendMessage", new DiscordError("unavailable"));
  }
  const first = await setup(host.userId, "Stuck Op");
  await bot.app.actions.drain();
  expect(await load(first.id)).toMatchObject({ status: "QUEUED" });

  const refused = await setup(host.userId, "Blocked Op");
  await bot.app.actions.drain();
  expect(await load(refused.id)).toMatchObject({ status: "FAILED" });

  for (const wait of [5_000, 30_000, 120_000, 600_000]) {
    bot.clock.advance(wait);
    await bot.app.actions.drain();
  }
  expect(await load(first.id)).toMatchObject({ status: "FAILED" });
  const freed = await setup(host.userId, "Fresh Op");
  await bot.app.actions.drain();
  expect(await load(freed.id)).toMatchObject({ status: "SUCCEEDED" });
  expect((await eventsOn(voice)).map((e) => [e.name, e.state])).toEqual([
    ["Stuck Op", "CANCELLED"],
    ["Fresh Op", "DRAFT"],
  ]);
});

test("a setup whose thread summary is refused cancels the draft, notes why in the thread and archives it", async () => {
  const voice = channel(5);
  inVoice(voice, host.userId);
  discord.failNext("sendMessage", new DiscordError("permission"));
  const row = await setup(host.userId, "Refused Op");
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "FAILED" });
  expect((await eventsOn(voice)).map((e) => e.state)).toEqual(["CANCELLED"]);
  const notes = writes("sendMessage")
    .map((call) => JSON.stringify(call.args))
    .filter((args) => args.includes("Setup failed:"));
  expect(notes).toHaveLength(1);
  expect(notes[0]).toContain(
    `Setup failed: I was missing a Discord permission. The draft was cancelled. Details: A-${row.id}`,
  );
  expect(writes("archiveThread")).toHaveLength(1);
});

test("Start is refused while setup is still creating the thread, and setup that then gives up does not claim it cancelled an event cancelled meanwhile", async () => {
  const voice = channel(40);
  inVoice(voice, host.userId);
  discord.failNext("createThread", new DiscordError("unavailable"));
  const first = await setup(host.userId, "Slow Op");
  await bot.app.actions.drain();
  expect(await load(first.id)).toMatchObject({ status: "QUEUED" });
  const [draft] = await eventsOn(voice);
  const press = async (kind: string) => {
    const row = await bot.app.actions.submit(
      kind,
      { args: [String(draft!.id)], messageId: "1" },
      { source: "button", actorDiscordUserId: host.userId },
    );
    await bot.app.actions.drain();
    return load(row!.id);
  };
  expect(await press("event.start")).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("still being set up") },
  });
  expect(await eventState(database.db, draft!.id)).toBe("DRAFT");
  expect(await press("event.cancel")).toMatchObject({ status: "SUCCEEDED" });
  discord.failNext("createThread", new DiscordError("permission"));
  bot.clock.advance(5_000);
  await bot.app.actions.drain();
  const failed = await load(first.id);
  expect(failed).toMatchObject({
    status: "FAILED",
    report: { headline: expect.stringContaining("so I left it as it is") },
  });
  expect(JSON.stringify(failed.report)).not.toContain("Draft cancelled");
});

test("re-running setup after its commit writes no second event, and reuses a thread created before the crash, even listed after another event's, but not one another setup may own", async () => {
  const voice = channel(4);
  inVoice(voice, host.userId);
  const created = writes("createThread").length;
  discord.failNext("createThread", new DiscordError("unavailable"));
  const row = await setup(host.userId, "Retry Op");
  await bot.app.actions.drain();
  expect(await load(row.id)).toMatchObject({ status: "QUEUED", attempts: 1 });

  const parent = bot.app.config.channels.eventTracking;
  const threadId = snowflake(800_001);
  discord.data.threads.push({
    threadId,
    channelId: parent,
    name: "Tier 1 | Retry Op",
  });
  const rival = channel(5);
  discord.data.voice = {
    [voice]: [host],
    [rival]: [other],
  };
  const second = await setup(other.userId, "Retry Op");
  await bot.app.actions.drain();
  expect(await load(second.id)).toMatchObject({ status: "SUCCEEDED" });
  expect(writes("createThread")).toHaveLength(created + 1);
  const rivalThread = discord.data.threads.pop()!;
  discord.data.threads.unshift(rivalThread);
  bot.clock.advance(5_000);
  await bot.app.actions.drain();

  expect(await load(row.id)).toMatchObject({ status: "SUCCEEDED" });
  const events = await eventsOn(voice);
  expect(events).toHaveLength(1);
  const [stored] = await database.db
    .select({ threadId: event.threadId })
    .from(event)
    .where(eq(event.id, events[0]!.id));
  expect(stored!.threadId).toBe(threadId);
  expect(writes("createThread")).toHaveLength(created + 1);
});

test("two actions posting the same missing summary at once post it once", async () => {
  const voice = channel(6);
  inVoice(voice, host.userId);
  await setup(host.userId, "Summary Op");
  await bot.app.actions.drain();
  const [draft] = await eventsOn(voice);
  await database.db
    .delete(eventMessage)
    .where(
      and(
        eq(eventMessage.eventSessionId, draft!.id),
        eq(eventMessage.kind, "TRACKING_SUMMARY_PARENT_VC"),
      ),
    );
  const running = await database.db
    .insert(action)
    .values(
      [1, 2].map(() => ({
        kind: "test.sync",
        status: "RUNNING" as const,
        payload: {},
        source: "system" as const,
      })),
    )
    .returning({ id: action.id });
  const posted = writes("sendMessage").length;

  const results = await Promise.allSettled(
    running.map(({ id }) =>
      syncSummary(
        {
          db: database.db,
          discord,
          action: {
            id,
            ref: `A-${id}`,
            kind: "test.sync",
            actorDiscordUserId: null,
            replyToken: null,
          },
        },
        draft!.id,
      ),
    ),
  );

  const refusals = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  expect(refusals.every((reason) => reason instanceof RetryLater)).toBe(true);
  const sends = writes("sendMessage").slice(posted);
  expect(sends.map((call) => call.args[0])).toEqual([voice]);
  const [ref] = await database.db
    .select({ messageId: eventMessage.messageId })
    .from(eventMessage)
    .where(
      and(
        eq(eventMessage.eventSessionId, draft!.id),
        eq(eventMessage.kind, "TRACKING_SUMMARY_PARENT_VC"),
      ),
    );
  expect(ref!.messageId).not.toMatch(/^pending:/);
});

test("a summary claimed by a running action is retried later; once that action ended, it is found in the channel, not posted again", async () => {
  const voice = channel(7);
  inVoice(voice, host.userId);
  await setup(host.userId, "Claimed Op");
  await bot.app.actions.drain();
  const [draft] = await eventsOn(voice);
  const parentSummary = and(
    eq(eventMessage.eventSessionId, draft!.id),
    eq(eventMessage.kind, "TRACKING_SUMMARY_PARENT_VC"),
  );
  const [posted] = await database.db
    .select({ messageId: eventMessage.messageId })
    .from(eventMessage)
    .where(parentSummary);
  const [owner, later] = await database.db
    .insert(action)
    .values(
      [1, 2].map(() => ({
        kind: "test.sync",
        status: "RUNNING" as const,
        payload: {},
        source: "system" as const,
      })),
    )
    .returning({ id: action.id });
  await database.db
    .update(eventMessage)
    .set({ messageId: pendingMessageId(owner!.id) })
    .where(parentSummary);
  const sends = writes("sendMessage").length;
  const edits = writes("editMessage").length;
  const id = later!.id;
  const sync = () =>
    syncSummary(
      {
        db: database.db,
        discord,
        action: {
          id,
          ref: `A-${id}`,
          kind: "test.sync",
          actorDiscordUserId: null,
          replyToken: null,
        },
      },
      draft!.id,
    );

  await expect(sync()).rejects.toBeInstanceOf(RetryLater);
  expect(writes("editMessage").length - edits).toBe(1);
  await database.db
    .update(action)
    .set({ status: "FAILED" })
    .where(eq(action.id, owner!.id));
  await sync();

  expect(writes("sendMessage")).toHaveLength(sends);
  const [ref] = await database.db
    .select({ messageId: eventMessage.messageId })
    .from(eventMessage)
    .where(parentSummary);
  expect(ref!.messageId).toBe(posted!.messageId);
});

test("a stale summary claim is taken over once; a second taker with the same old claim, and a save under it, are refused", async () => {
  const voice = channel(8);
  inVoice(voice, host.userId);
  const ended = await setup(host.userId, "Takeover Op");
  await bot.app.actions.drain();
  const [draft] = await eventsOn(voice);
  const target = {
    eventId: draft!.id,
    kind: "TRACKING_SUMMARY_PARENT_VC" as const,
    channelId: voice,
  };
  const stale = pendingMessageId(ended.id);
  await database.db
    .update(eventMessage)
    .set({ messageId: stale })
    .where(
      and(
        eq(eventMessage.eventSessionId, draft!.id),
        eq(eventMessage.kind, target.kind),
      ),
    );

  const first = pendingMessageId(ended.id + 1_000);
  const second = pendingMessageId(ended.id + 2_000);
  const taken = await Promise.all([
    takeOverMessage(database.db, target, stale, first),
    takeOverMessage(database.db, target, stale, second),
  ]);

  expect(taken.filter(Boolean)).toHaveLength(1);
  await saveMessageId(database.db, target, stale, snowflake(900_001));
  const [ref] = await database.db
    .select({ messageId: eventMessage.messageId })
    .from(eventMessage)
    .where(
      and(
        eq(eventMessage.eventSessionId, draft!.id),
        eq(eventMessage.kind, target.kind),
      ),
    );
  expect(ref!.messageId).toBe(taken[0] ? first : second);
});

test("a draft's creation time is the bot's clock, whatever the session's time zone", async () => {
  const now = new Date("2026-03-04T05:06:07.890Z");
  const created = await database.db.transaction(async (tx) => {
    await tx.execute(sql`set local time zone 'America/Chicago'`);
    const saved = await createDraft(tx, {
      actionId: 999_999,
      channelId: channel(900),
      tierCode: "TIER_1",
      name: "Time zone",
      expectedDuration: 60,
      host,
      now,
    });
    if (saved.kind !== "created") throw new Error(saved.kind);
    return saved.eventId;
  });
  const [row] = await database.db
    .select({ createdAt: event.createdAt, updatedAt: event.updatedAt })
    .from(event)
    .where(eq(event.id, created));
  const [parent] = await database.db
    .select({ createdAt: eventChannel.createdAt })
    .from(eventChannel)
    .where(eq(eventChannel.eventSessionId, created));
  expect(row).toEqual({ createdAt: now, updatedAt: now });
  expect(parent).toEqual({ createdAt: now });
});
