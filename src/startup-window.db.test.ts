import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  FALLBACK_POLL_MS,
  FAST_POLL_MS,
  STARTUP_WINDOW_MS,
} from "./actions/worker.ts";
import { settableClock } from "./clock.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./db/testing/test-database.ts";
import { STARTUP_RELOAD_MS } from "./features/events/tracker.ts";
import { createTestApp, TEST_START, type TestApp } from "./testing/app.ts";

const SECOND = 1_000;
const STEP = 5 * SECOND;
const SPAN = STARTUP_WINDOW_MS + FALLBACK_POLL_MS;

let database: TestDatabase;
let bot: TestApp | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  vi.useRealTimers();
  await bot?.tracker.stop();
  await bot?.app.actions.stop();
  bot?.stop();
});

afterAll(async () => {
  await database.drop();
});

async function settle(): Promise<void> {
  const pool = database.db.$client;
  for (let quiet = 0; quiet < 3;) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    const idle = pool.waitingCount === 0 && pool.idleCount === pool.totalCount;
    quiet = idle ? quiet + 1 : 0;
  }
}

async function statementTimes(begin: () => void): Promise<number[]> {
  const clock = settableClock(TEST_START);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  bot = await createTestApp({
    db: database.db,
    clock,
    env: { EVENT_TRACKING_INTERVAL_SECONDS: "30" },
  });
  const times: number[] = [];
  let before = database.db.statements();
  const record = (at: number) => {
    const now = database.db.statements();
    for (let n = before; n < now; n += 1) times.push(at / SECOND);
    before = now;
  };
  begin();
  await settle();
  record(0);
  for (let at = STEP; at <= SPAN; at += STEP) {
    clock.advance(STEP);
    await vi.advanceTimersByTimeAsync(STEP);
    await settle();
    record(at);
  }
  return times;
}

const every = (periodMs: number, untilMs: number) =>
  Array.from(
    { length: untilMs / periodMs + 1 },
    (_, n) => (n * periodMs) / SECOND,
  );

test("the startup window outlasts the overlap deploy.sh allows", () => {
  const script = readFileSync("deploy/deploy.sh", "utf8");
  const health = /ARBITER_HEALTH_TIMEOUT:-(\d+)\}/.exec(script)?.[1];
  const grace = /^stop_timeout=(\d+)$/m.exec(script)?.[1];
  expect([health, grace]).toEqual([expect.any(String), expect.any(String)]);
  const overlapMs = (Number(health) + Number(grace)) * SECOND;
  expect(STARTUP_WINDOW_MS).toBeGreaterThan(overlapMs);
});

test("for its first five minutes an instance reloads active events every tracking interval up to 60 s, then every 15 minutes", async () => {
  const times = await statementTimes(() => bot!.tracker.start());
  const reload = Math.min(STARTUP_RELOAD_MS, 30 * SECOND);
  expect(times).toEqual([...every(reload, STARTUP_WINDOW_MS), SPAN / SECOND]);
});

test("for its first five minutes an instance claims every 5 s, then every 15 minutes with a read of the next due action", async () => {
  const times = await statementTimes(() => bot!.app.actions.start());
  expect(times).toEqual([
    ...every(FAST_POLL_MS, STARTUP_WINDOW_MS),
    STARTUP_WINDOW_MS / SECOND,
    SPAN / SECOND,
    SPAN / SECOND,
  ]);
});
