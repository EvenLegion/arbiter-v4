import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { systemClock } from "../clock.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { DiscordError } from "../discord/port.ts";
import { createLog } from "../log.ts";
import { EXIT_POST_MS, readyIncident, stoppingIncident } from "./lifecycle.ts";
import { createIncidents, INCIDENT_LIMITS } from "./reporter.ts";
import type { Incident } from "./render.ts";

const CHANNEL = "900000000000000001";
const log = createLog("silent");

const reporter = (discord: FakeDiscord, channelId: string | undefined) =>
  createIncidents({ discord, clock: systemClock, log, channelId });

const incident = (key: string, title = key): Incident => ({
  key,
  severity: "error",
  title,
});

const posts = (discord: FakeDiscord) =>
  discord.data.messages.map((m) => m.message.embeds?.[0]);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-08T00:00:30Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

test("with no channel set nothing is posted", async () => {
  const discord = new FakeDiscord();
  const incidents = reporter(discord, undefined);
  incidents.report(incident("a"));
  await vi.advanceTimersByTimeAsync(INCIDENT_LIMITS.dedupeMs);
  expect(discord.calls).toEqual([]);
  expect(incidents.status().configured).toBe(false);
});

test("the same problem within ten minutes is posted once, then counted in one line", async () => {
  const discord = new FakeDiscord();
  const incidents = reporter(discord, CHANNEL);
  incidents.report(incident("a", "Failed · End Event"));
  incidents.report(incident("a", "Failed · End Event"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(posts(discord)).toHaveLength(1);

  await vi.advanceTimersByTimeAsync(INCIDENT_LIMITS.dedupeMs);
  const [, repeat] = posts(discord);
  expect(posts(discord)).toHaveLength(2);
  expect(repeat?.fields?.at(-1)?.value).toMatch(/^This happened 1 more time/);
  incidents.stop();
});

test("with a ping role set, only a new problem pings it; repeats and ready lines do not", async () => {
  const discord = new FakeDiscord();
  const role = "900000000000000002";
  const incidents = createIncidents({
    discord,
    clock: systemClock,
    log,
    channelId: CHANNEL,
    pingRoleId: role,
  });
  incidents.report(readyIncident("1.0.0"));
  incidents.report(incident("a"));
  incidents.report(incident("a"));
  await vi.advanceTimersByTimeAsync(INCIDENT_LIMITS.dedupeMs + 1_000);
  expect(
    discord.data.messages.map(({ message }) => [
      message.content,
      message.allowed_mentions,
    ]),
  ).toEqual([
    [undefined, { parse: [] }],
    [`<@&${role}>`, { parse: [], roles: [role] }],
    [undefined, { parse: [] }],
  ]);
  incidents.stop();
});

test("a storm posts five a minute, then one summary of what did not fit", async () => {
  const discord = new FakeDiscord();
  const incidents = reporter(discord, CHANNEL);
  for (let n = 0; n < 60; n += 1)
    incidents.report(incident(`k${n}`, "Tick dropped"));
  await vi.advanceTimersByTimeAsync(59_000);
  expect(posts(discord)).toHaveLength(INCIDENT_LIMITS.postsPerMinute);

  await vi.advanceTimersByTimeAsync(INCIDENT_LIMITS.stormEveryMs);
  const summary = posts(discord).find((embed) =>
    embed?.title?.endsWith("more problems than I could post"),
  );
  expect(summary).toMatchObject({
    title: "9 more problems than I could post",
    description: "9× Tick dropped",
  });
  incidents.stop();
});

test("three refused posts suspend posting without rejecting, and one line says what was missed", async () => {
  const discord = new FakeDiscord();
  for (let n = 0; n < 3; n += 1) {
    discord.failNext("sendMessage", new DiscordError("unknown_channel"));
  }
  const incidents = reporter(discord, CHANNEL);
  for (const key of ["a", "b", "c"]) incidents.report(incident(key));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(incidents.status().suspendedSince).not.toBeNull();
  incidents.report(incident("d"));
  incidents.report(incident("e"));

  await vi.advanceTimersByTimeAsync(INCIDENT_LIMITS.suspendMs);
  expect(posts(discord).map((embed) => embed?.description)).toEqual([
    "5 problems were only logged.",
  ]);
  expect(incidents.status().suspendedSince).toBeNull();
  expect(incidents.status().refusedAt).toBeNull();
  incidents.stop();
});

test("two instances that see the same problem in the same slot post one message", async () => {
  const discord = new FakeDiscord();
  const first = reporter(discord, CHANNEL);
  const second = reporter(discord, CHANNEL);
  first.report(incident("gateway"));
  second.report(incident("gateway"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(posts(discord)).toHaveLength(1);
  first.stop();
  second.stop();
});

test("an incident keeps the nonce of the slot it happened in, even when it is posted in the next one", async () => {
  vi.setSystemTime(new Date("2026-12-08T00:04:00Z"));
  const discord = new FakeDiscord();
  const busy = reporter(discord, CHANNEL);
  const idle = reporter(discord, CHANNEL);
  for (const key of ["a", "b", "c", "d", "e"]) busy.report(incident(key));
  await vi.advanceTimersByTimeAsync(59_000);
  busy.report(incident("gateway"));
  idle.report(incident("gateway"));
  await vi.advanceTimersByTimeAsync(2 * 60_000);
  expect(
    posts(discord).filter((embed) => embed?.title === "gateway"),
  ).toHaveLength(1);
  busy.stop();
  idle.stop();
});

test("a start and a stop each post one line", async () => {
  const discord = new FakeDiscord();
  const incidents = reporter(discord, CHANNEL);
  incidents.report(readyIncident("4.3.1"));
  await vi.advanceTimersByTimeAsync(1_000);
  incidents.stop();
  await incidents.flushNow(stoppingIncident("4.3.0", 2), EXIT_POST_MS);
  expect(posts(discord).map((embed) => embed?.title)).toEqual([
    "Arbiter 4.3.1 is ready.",
    "Arbiter 4.3.0 is stopping. Handed back 2 actions.",
  ]);
});

class HungDiscord extends FakeDiscord {
  override sendMessage(): ReturnType<FakeDiscord["sendMessage"]> {
    return new Promise(() => undefined);
  }
}

test("a post before exiting gives up after its timeout", async () => {
  const incidents = reporter(new HungDiscord(), CHANNEL);
  let settled = false;
  const flushed = incidents
    .flushNow(incident("crash"), EXIT_POST_MS)
    .then(() => {
      settled = true;
    });
  await vi.advanceTimersByTimeAsync(EXIT_POST_MS - 1);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await flushed;
  expect(settled).toBe(true);
});
