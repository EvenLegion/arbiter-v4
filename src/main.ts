import { createApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { loadConfig } from "./config.ts";
import { createDb } from "./db/client.ts";
import { migrate } from "./db/migrate.ts";
import { FakeDiscord } from "./discord/fake.ts";
import { createLog } from "./log.ts";

const config = loadConfig();
const log = createLog(config.logLevel);

if (!config.discord.fake) {
  throw new Error(
    "The live Discord adapter arrives with AV4-08. Run ./dev fake (DISCORD_FAKE=1) until then.",
  );
}

const migrated = await migrate(config.databaseUrl);
log.info(
  {
    adopted: migrated.adopted,
    applied: migrated.applied,
    ahead: migrated.ahead,
  },
  "Database migrated",
);

const db = createDb(config.databaseUrl, { log });
const bot = await createApp({
  config,
  clock: systemClock,
  log,
  db,
  discord: new FakeDiscord(),
});

log.info(
  { discord: "fake", divisions: bot.app.divisions.list().length },
  "Ready: ingress on",
);
