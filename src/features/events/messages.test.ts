import { afterAll, expect, test } from "vitest";
import { createDb } from "../../db/client.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { createLog } from "../../log.ts";
import { postLine, syncSummary } from "./messages.ts";
import type { EventView } from "./store.ts";

const db = createDb("postgres://127.0.0.1:1/arbiter_test", {
  log: createLog("silent"),
});
const action = {
  id: 7,
  ref: "A-7",
  kind: "event.end",
  actorDiscordUserId: null,
  replyToken: null,
};
const view: EventView = {
  id: 3,
  name: "Op",
  state: "ACTIVE",
  threadId: "thread",
  eventPingSentAt: null,
  tierName: "Tier 1",
  meritAmount: 1,
  hostDiscordUserId: "100000000000000001",
  channels: [
    { channelId: "main", kind: "PARENT_VC" },
    { channelId: "sub", kind: "CHILD_VC" },
  ],
  messages: [
    { kind: "TRACKING_SUMMARY", channelId: "thread", messageId: "m1" },
    { kind: "TRACKING_SUMMARY_PARENT_VC", channelId: "main", messageId: "m2" },
  ],
};

afterAll(() => db.close());

test("a channel that refuses a timeline line does not stop the others", async () => {
  const discord = new FakeDiscord();
  discord.failNext("sendMessage", new DiscordError("unknown_channel"));

  const posted = postLine(
    { db, discord, action },
    ["thread", "main", "sub"],
    { content: "x" },
    (index) => `tl${index}`,
  );

  await expect(posted).rejects.toThrow("Timeline sent to 2 of 3 channels");
  expect(discord.calls.map((call) => call.args[0])).toEqual(["main", "sub"]);
});

test("a rate limit after one channel got the line does not send it again", async () => {
  const discord = new FakeDiscord();
  discord.failNext("sendMessage", new DiscordError("rate_limited"));

  const posted = postLine(
    { db, discord, action },
    ["thread", "main", "sub"],
    { content: "x" },
    (index) => `tl${index}`,
  );

  await expect(posted).rejects.toThrow("Timeline sent to 2 of 3 channels");
});

test("a summary copy that cannot be edited does not stop the other", async () => {
  const discord = new FakeDiscord();
  discord.failNext("editMessage", new DiscordError("unknown_channel"));

  const synced = syncSummary({ db, discord, action }, 3, undefined, view);

  await expect(synced).rejects.toThrow("unknown_channel");
  expect(discord.calls.map((call) => [call.method, call.args[0]])).toEqual([
    ["editMessage", "main"],
  ]);
});
