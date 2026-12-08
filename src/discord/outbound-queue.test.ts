import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock } from "../clock.ts";
import { FakeDiscord } from "./fake.ts";
import { type Paused, OutboundQueue, queuedDiscord } from "./outbound-queue.ts";
import { DiscordError, type Priority } from "./port.ts";

function setup() {
  const logged: string[] = [];
  const log = pino(
    { base: null },
    { write: (line: string) => logged.push(line) },
  );
  const paused: Paused[] = [];
  const queue = new OutboundQueue({
    clock: systemClock,
    log,
    onPause: (pause) => paused.push(pause),
  });
  const fake = new FakeDiscord();
  const discord = queuedDiscord(fake, queue);
  const bulk = discord.as("background");
  return { queue, fake, discord, bulk, logged, paused };
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const limited = (retryAfterMs: number) =>
  new DiscordError("rate_limited", "rate limited", { retryAfterMs });

describe("outbound queue", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-08T00:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts an interactive call queued behind 50 background calls before the third", async () => {
    const { fake, discord, bulk } = setup();
    const sync = Array.from({ length: 50 }, (_, i) =>
      bulk.addRole(`member-${i}`, "role", "sync"),
    );
    const reply = discord.editMessage("channel", "message", { content: "+1" });
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all([...sync, reply]);
    const methods = fake.calls.map((call) => call.method);
    expect(methods.indexOf("editMessage")).toBe(2);
    expect(methods).toHaveLength(51);
  });

  it("keeps 8 calls in flight, 2 background, and starts 4 background a second", async () => {
    const { queue } = setup();
    const inFlight: Record<Priority, number> = {
      interactive: 0,
      background: 0,
    };
    const peak = { total: 0, background: 0 };
    const backgroundStarts: number[] = [];
    const task = (priority: Priority, ms: number) =>
      queue.run(priority, async () => {
        inFlight[priority] += 1;
        peak.total = Math.max(
          peak.total,
          inFlight.interactive + inFlight.background,
        );
        peak.background = Math.max(peak.background, inFlight.background);
        if (priority === "background") backgroundStarts.push(Date.now());
        await pause(ms);
        inFlight[priority] -= 1;
      });
    const calls = [
      ...Array.from({ length: 40 }, () => task("background", 10)),
      ...Array.from({ length: 30 }, () => task("interactive", 500)),
    ];
    await vi.advanceTimersByTimeAsync(15_000);
    await Promise.all(calls);
    expect(peak).toEqual({ total: 8, background: 2 });
    expect(backgroundStarts).toHaveLength(40);
    for (let i = 4; i < backgroundStarts.length; i += 1) {
      const start = backgroundStarts[i] ?? 0;
      const fourBefore = backgroundStarts[i - 4] ?? 0;
      expect(start - fourBefore).toBeGreaterThanOrEqual(1_000);
    }
  });

  it("pauses background on a rate limit while interactive calls proceed", async () => {
    const { fake, discord, bulk } = setup();
    fake.failNext("addRole", limited(30_000));
    await expect(bulk.addRole("a", "role", "sync")).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterMs: 30_000,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(bulk.addRole("b", "role", "sync")).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterMs: 20_000,
    });
    await discord.addRole("c", "role", "give");
    await vi.advanceTimersByTimeAsync(20_000);
    await bulk.addRole("d", "role", "sync");

    fake.failNext("addRole", limited(3_000));
    await expect(bulk.addRole("e", "role", "sync")).rejects.toMatchObject({
      kind: "rate_limited",
    });
    const shortWait = bulk.addRole("f", "role", "sync");
    await vi.advanceTimersByTimeAsync(2_999);
    expect(fake.calls.map((call) => call.args[0])).toEqual(["c", "d"]);
    await vi.advanceTimersByTimeAsync(1);
    await shortWait;
    expect(fake.calls.map((call) => call.args[0])).toEqual(["c", "d", "f"]);
  });

  it("pauses background for 5 minutes on the 301st invalid response in a minute", async () => {
    const { queue, fake, discord, bulk, logged, paused } = setup();
    queue.invalidResponse();
    await vi.advanceTimersByTimeAsync(60_000);
    for (let i = 0; i < 300; i += 1) {
      queue.invalidResponse(i < 200 ? 403 : 429);
      await vi.advanceTimersByTimeAsync(100);
    }
    await bulk.addRole("a", "role", "sync");
    expect(logged).toEqual([]);

    queue.invalidResponse();
    await expect(bulk.addRole("b", "role", "sync")).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterMs: 300_000,
    });
    expect(logged).toHaveLength(1);
    expect(paused).toEqual([
      {
        until: new Date(Date.now() + 300_000),
        refused: 301,
        commonest: 403,
      },
    ]);
    await discord.addRole("c", "role", "give");
    await vi.advanceTimersByTimeAsync(300_000);
    await bulk.addRole("d", "role", "sync");
    expect(fake.calls.map((call) => call.args[0])).toEqual(["a", "c", "d"]);
  });
});
