import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { nameChangeRequest } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { createTestApp, type TestApp } from "../../testing/app.ts";
import { buildMember, snowflake } from "../../testing/fixtures.ts";
import { requestName } from "./actions.ts";
import { createNameRequest } from "./store.ts";
import { threadName } from "./view.ts";

let database: TestDatabase;
let bot: TestApp;
let discord: FakeDiscord;
const requester = buildMember({ nickname: "Old" });

beforeAll(async () => {
  database = await createTestDatabase();
  discord = new FakeDiscord({ members: [requester] });
  bot = await createTestApp({ db: database.db, discord });
});

afterAll(async () => {
  bot.stop();
  await database.drop();
});

test("a recovered review thread with no form of the bot's gets the form posted, and no second thread", async () => {
  const { request } = await database.db.transaction((tx) =>
    createNameRequest(tx, {
      member: requester,
      requestedName: "New",
      reason: "Typo",
      actionId: 0,
    }),
  );
  const threadId = snowflake(900_001);
  discord.data.threads.push({
    threadId,
    channelId: bot.app.config.channels.botRequests,
    name: threadName(request),
  });

  await bot.app.actions.submit(
    requestName.kind,
    { requested_name: "Other", reason: "Typo" },
    { source: "command", actorDiscordUserId: requester.userId },
  );
  await bot.app.actions.drain();

  const calls = discord.calls.map((call) => call.method);
  expect(calls).not.toContain("createThread");
  const sent = discord.calls.filter((call) => call.method === "sendMessage");
  expect(sent.map((call) => call.args[0])).toEqual([threadId]);
  const [saved] = await database.db
    .select({ reviewThreadId: nameChangeRequest.reviewThreadId })
    .from(nameChangeRequest)
    .where(eq(nameChangeRequest.id, request.id));
  expect(saved?.reviewThreadId).toBe(threadId);
});
