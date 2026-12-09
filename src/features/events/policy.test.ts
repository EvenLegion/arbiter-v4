import { expect, test } from "vitest";
import { eventSessionState } from "../../db/schema/index.ts";
import { DiscordError } from "../../discord/port.ts";
import { buildMember } from "../../testing/fixtures.ts";
import {
  feedbackUrl,
  canTransition,
  channelChoices,
  childName,
  definiteRefusal,
  holdsChannel,
  isDue,
  OFFERED_TIERS,
  tierDrift,
  runsTooLong,
  isExpectedDuration,
  pendingMessageId,
  pendingThreadId,
  reusableThread,
  SETUP_KIND,
  voiceSnapshot,
} from "./policy.ts";
import { pingMessage } from "./view.ts";

const ALLOWED = new Set([
  "DRAFT>ACTIVE",
  "DRAFT>CANCELLED",
  "ACTIVE>ENDED_PENDING_REVIEW",
  "ENDED_PENDING_REVIEW>FINALIZED_WITH_MERITS",
  "ENDED_PENDING_REVIEW>FINALIZED_NO_MERITS",
]);

test("only the event transitions v3 allows are allowed", () => {
  const states = eventSessionState.enumValues;
  const allowed = states.flatMap((from) =>
    states.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
  );
  expect(new Set(allowed)).toEqual(ALLOWED);
});

const setup = (status: "RUNNING" | "QUEUED" | "FAILED") => ({
  kind: SETUP_KIND,
  status,
});

test("a draft stops holding its channel once its setup ended without posting the thread summary", () => {
  const pending = {
    state: "DRAFT" as const,
    threadId: pendingThreadId(7),
    summaryMessageId: null,
  };
  expect(holdsChannel(pending, setup("RUNNING"))).toBe(true);
  expect(holdsChannel(pending, setup("QUEUED"))).toBe(true);
  expect(holdsChannel(pending, setup("FAILED"))).toBe(false);
  expect(holdsChannel(pending, undefined)).toBe(false);
  const threaded = { ...pending, threadId: "123" };
  expect(holdsChannel(threaded, undefined)).toBe(true);
  const unposted = { ...threaded, summaryMessageId: pendingMessageId(7) };
  expect(holdsChannel(unposted, setup("RUNNING"))).toBe(true);
  expect(holdsChannel(unposted, setup("FAILED"))).toBe(false);
  expect(
    holdsChannel(unposted, { kind: "event.start", status: "FAILED" }),
  ).toBe(true);
  expect(
    holdsChannel({ ...threaded, summaryMessageId: "456" }, setup("FAILED")),
  ).toBe(true);
  expect(holdsChannel({ ...pending, state: "ACTIVE" }, setup("FAILED"))).toBe(
    true,
  );
});

test("a found thread is reused only when no event saved it and no other pending setup could own it", () => {
  const name = "Tier 1 | Op";
  const saved = { threadId: "9", name: "Op", tierName: "Tier 1" };
  const pending = { ...saved, threadId: pendingThreadId(3) };
  expect(reusableThread(["9"], name, [])).toBe("9");
  expect(reusableThread(["9"], name, [saved])).toBe(null);
  expect(reusableThread(["9", "8"], name, [saved])).toBe("8");
  expect(reusableThread(["8"], name, [pending])).toBe(null);
  expect(reusableThread(["8"], name, [{ ...pending, name: "Other" }])).toBe(
    "8",
  );
});

test("only v3's five expected durations are accepted", () => {
  expect([60, 90, 120, 150, 180].every(isExpectedDuration)).toBe(true);
  expect([0, 30, 59, 61, 75, 210, -60].some(isExpectedDuration)).toBe(false);
});

test("channel choices leave out reserved channels, match the typed text in any case, and list the newest first", () => {
  const channels = [
    { id: "100000000000000001", name: "Ops Alpha" },
    { id: "100000000000000300", name: "Lounge" },
    { id: "100000000000000020", name: "ops bravo" },
    { id: "99999999999999999", name: "Old Ops" },
    { id: "100000000000000400", name: "Ops Reserved" },
  ];
  const reserved = new Set(["100000000000000400"]);
  expect(channelChoices(channels, reserved, " OPS ")).toEqual([
    { name: "ops bravo", value: "100000000000000020" },
    { name: "Ops Alpha", value: "100000000000000001" },
    { name: "Old Ops", value: "99999999999999999" },
  ]);
  expect(channelChoices(channels, reserved, "").map((c) => c.value)).toEqual([
    "100000000000000300",
    "100000000000000020",
    "100000000000000001",
    "99999999999999999",
  ]);
  const many = Array.from({ length: 30 }, (_, n) => ({
    id: String(1000 + n),
    name: "x".repeat(120),
  }));
  const limited = channelChoices(many, new Set(), "");
  expect(limited).toHaveLength(25);
  expect(limited[0]).toEqual({ name: "x".repeat(100), value: "1029" });
});

test("a rename that is absent or blank renames nothing; a given name is trimmed and cut to 100 characters", () => {
  expect(childName(undefined)).toBeNull();
  expect(childName("   ")).toBeNull();
  expect(childName("  Overflow  ")).toBe("Overflow");
  expect(childName(` ${"y".repeat(120)}`)).toBe("y".repeat(100));
});

test("an event is due once a whole interval has passed since its last tick", () => {
  const last = new Date("2026-06-01T12:00:00.000Z");
  const at = (ms: number) => new Date(last.getTime() + ms);
  expect(isDue(last, at(59_999), 60)).toBe(false);
  expect(isDue(last, at(60_000), 60)).toBe(true);
  expect(isDue(last, at(180_000), 60)).toBe(true);
});

test("the voice snapshot counts a member in two tracked channels once and leaves out bots", () => {
  const alice = buildMember();
  const bot = buildMember({ isBot: true });
  const bob = buildMember();
  const present = voiceSnapshot([[alice, bot], null, [bob, alice], []]);
  expect(present.map((m) => m.userId).toSorted()).toEqual(
    [alice.userId, bob.userId].toSorted(),
  );
});

test("a refused send releases the Event Ping claim; an unknown outcome or a rate limit does not", () => {
  expect(definiteRefusal(new DiscordError("permission"))).toBe("permission");
  expect(definiteRefusal(new DiscordError("unknown_channel"))).toBe(
    "unknown_channel",
  );
  expect(definiteRefusal(new DiscordError("unavailable"))).toBeNull();
  expect(definiteRefusal(new DiscordError("rate_limited"))).toBeNull();
  expect(definiteRefusal(new Error("socket hang up"))).toBeNull();
});

test("the Event Ping mentions only the ping role, whatever the event is called", () => {
  for (const name of ["Mining Op", "@everyone <@123> <@&456> @here"]) {
    expect(pingMessage("789", name, "321").allowed_mentions).toEqual({
      parse: [],
      roles: ["789"],
      users: [],
    });
  }
});

test("the feedback link encodes the event name strictly, so a masked link stays whole", () => {
  const url = feedbackUrl("https://forms.example/f?e={event}", "Op (Night) :)");
  expect(url).toBe("https://forms.example/f?e=Op%20%28Night%29%20%3A%29");
  expect(feedbackUrl("https://x/?a={event}", "it's *1*!")).toBe(
    "https://x/?a=it%27s%20%2A1%2A%21",
  );
});

test("an event runs too long past twice its expected duration plus an hour", () => {
  const start = new Date("2026-01-01T00:00:00Z");
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  expect(runsTooLong(start, 60, at(180))).toBe(false);
  expect(runsTooLong(start, 60, at(181))).toBe(true);
  expect(runsTooLong(start, null, at(61))).toBe(true);
  expect(runsTooLong(null, 60, at(1000))).toBe(false);
});

test("tier drift names each tier whose stored amount differs, and each tier only one side has", () => {
  expect(tierDrift(OFFERED_TIERS, OFFERED_TIERS)).toEqual([]);
  const stored = [
    ...OFFERED_TIERS.filter((t) => t.code !== "TIER_0").map((t) =>
      t.code === "TIER_1" ? { ...t, meritAmount: 2 } : t,
    ),
    { code: "TIER_4", meritAmount: 5 },
  ];
  expect(tierDrift(OFFERED_TIERS, stored)).toEqual([
    "TIER_0",
    "TIER_1",
    "TIER_4",
  ]);
});
