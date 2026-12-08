import type { ActionDefinition } from "../actions/steps.ts";
import { createApp, type Bot } from "../app.ts";
import { settableClock, type SettableClock } from "../clock.ts";
import { loadConfig } from "../config.ts";
import type { Db } from "../db/client.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { createLog } from "../log.ts";

export interface TestApp extends Bot {
  readonly discord: FakeDiscord;
  readonly clock: SettableClock;
}

export const TEST_START = new Date("2026-06-01T12:00:00.000Z");

export async function createTestApp(options: {
  readonly db: Db;
  readonly discord?: FakeDiscord;
  readonly clock?: SettableClock;
  readonly actions?: readonly ActionDefinition[];
  readonly env?: Readonly<Record<string, string>>;
}): Promise<TestApp> {
  const discord = options.discord ?? new FakeDiscord();
  const clock = options.clock ?? settableClock(TEST_START);
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/arbiter_test",
    DISCORD_FAKE: "1",
    LOG_LEVEL: "silent",
    ...options.env,
  });
  const log = createLog(config.logLevel);
  const parts = { config, clock, log, db: options.db, discord };
  const bot = await createApp(
    parts,
    options.actions === undefined ? {} : { actions: options.actions },
  );
  return { ...bot, discord, clock };
}
