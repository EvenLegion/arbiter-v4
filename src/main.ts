import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "./app.ts";
import { systemClock } from "./clock.ts";
import { loadConfig } from "./config.ts";
import { createDb } from "./db/client.ts";
import { migrate } from "./db/migrate.ts";
import { FakeDiscord } from "./discord/fake.ts";
import { connectDiscord } from "./discord/live/client.ts";
import { OutboundQueue, queuedDiscord } from "./discord/outbound-queue.ts";
import { guildCommands } from "./discord/routes.ts";
import {
  PRUNE_EVERY_MS,
  PRUNE_RETRY_MS,
  submitPrune,
} from "./features/admin/actions.ts";
import { routes } from "./features/index.ts";
import { createLog } from "./log.ts";

const READY_FILE = join(tmpdir(), "arbiter-ready");

const config = loadConfig();
const log = createLog(config.logLevel);
const notReady = () => rmSync(READY_FILE, { force: true });
notReady();

const exitOnError = (what: string) => (error: unknown) => {
  notReady();
  log.fatal({ err: error }, `${what}; exiting`);
  process.exit(1);
};
process.on("uncaughtException", exitOnError("Uncaught exception"));
process.on("unhandledRejection", exitOnError("Unhandled rejection"));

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
const queue = new OutboundQueue({ clock: systemClock, log });
const live = config.discord.fake
  ? null
  : await connectDiscord({
      token: config.discord.token,
      guildId: config.guildId,
      log,
      onInvalidResponse: () => queue.invalidResponse(),
    });
const bot = await createApp({
  config,
  clock: systemClock,
  log,
  db,
  discord: queuedDiscord(live?.discord ?? new FakeDiscord(), queue),
});
await live?.registerCommands(guildCommands(routes, config));
const stopIngress =
  live?.listen({
    interaction: (ix) => bot.router.ingress(ix),
    memberEvent: (event) => bot.memberEvent(event),
  }) ?? (() => undefined);

bot.app.actions.start();
await bot.readyReviews();
let pruneTimer: NodeJS.Timeout | undefined;
const schedulePrune = (delayMs: number) => {
  pruneTimer = setTimeout(prune, delayMs);
};
function prune(): void {
  submitPrune(bot.app).then(
    () => schedulePrune(PRUNE_EVERY_MS),
    (error: unknown) => {
      log.error(
        { err: error, retryInMs: PRUNE_RETRY_MS },
        "The daily prune was not recorded; retrying",
      );
      schedulePrune(PRUNE_RETRY_MS);
    },
  );
}
prune();
bot.tracker.start();
writeFileSync(READY_FILE, `${process.pid}\n`);
log.info(
  {
    discord: live === null ? "fake" : "live",
    divisions: bot.app.divisions.list().length,
    readyFile: READY_FILE,
  },
  "Ready: ingress on",
);

let stopping = false;
async function stop(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  stopIngress();
  notReady();
  log.info({ signal }, "Stopping: ingress off");
  bot.stop();
  clearTimeout(pruneTimer);
  await bot.tracker.stop();
  await bot.app.actions.stop();
  await live?.destroy();
  await db.close();
  log.info("Stopped");
  process.exit(0);
}
process.on("SIGTERM", (signal) => void stop(signal));
process.on("SIGINT", (signal) => void stop(signal));
