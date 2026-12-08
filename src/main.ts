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
import {
  PRUNE_EVERY_MS,
  PRUNE_RETRY_MS,
  submitDigest,
  submitPrune,
} from "./features/admin/actions.ts";
import {
  crashIncident,
  EXIT_POST_MS,
  packageVersion,
  readyIncident,
  stoppingIncident,
} from "./incidents/lifecycle.ts";
import type { Incident } from "./incidents/render.ts";
import { pausedIncident } from "./incidents/background.ts";
import { gatewayWatch, streak } from "./incidents/watch.ts";
import { createIncidents } from "./incidents/reporter.ts";
import { createLog } from "./log.ts";

const READY_FILE = join(tmpdir(), "arbiter-ready");
const INGRESS_SETTLE_MS = 5_000;

const config = loadConfig();
const log = createLog(config.logLevel);
const version = packageVersion();
const startedAt = new Date();
const notReady = () => rmSync(READY_FILE, { force: true });
notReady();

let announce: ((incident: Incident) => Promise<void>) | undefined;
let stopIngress: () => void = () => undefined;
let stopWork: () => void = () => undefined;
let crashed: Promise<void> | undefined;
const exitOnError = (what: string) => (error: unknown) => {
  notReady();
  log.fatal({ err: error }, `${what}; exiting`);
  if (crashed !== undefined) return;
  if (announce === undefined) process.exit(1);
  stopIngress();
  stopWork();
  setTimeout(() => process.exit(1), EXIT_POST_MS + 500).unref();
  crashed = announce(crashIncident(version, error)).finally(() => {
    process.exit(1);
  });
};
process.on("uncaughtException", exitOnError("Uncaught exception"));
process.on("unhandledRejection", exitOnError("Unhandled rejection"));

let shutdown: ((signal: NodeJS.Signals) => Promise<void>) | undefined;
let stopping = false;
let pruneTimer: NodeJS.Timeout | undefined;
const onSignal = (signal: NodeJS.Signals) => {
  if (shutdown !== undefined) {
    void shutdown(signal);
    return;
  }
  notReady();
  log.info({ signal }, "Stopping during startup, before any work was taken");
  process.exit(0);
};
process.on("SIGTERM", onSignal);
process.on("SIGINT", onSignal);

const migrated = await migrate(config.databaseUrl);
log.info(
  {
    adopted: migrated.adopted,
    applied: migrated.applied,
    ahead: migrated.ahead,
  },
  "Database migrated",
);

if (!config.discord.fake && config.events.feedbackFormUrl === undefined) {
  log.warn(
    "EVENT_FEEDBACK_FORM_URL is not set, so no feedback link is posted when an event ends (D294)",
  );
}

const db = createDb(config.databaseUrl, { log });
let reportIncident: (incident: Incident) => void = () => undefined;
const gateway = gatewayWatch(
  (incident) => {
    reportIncident(incident);
  },
  () => new Date(),
);
const queue = new OutboundQueue({
  clock: systemClock,
  log,
  onPause: (paused) => {
    incidents.report(pausedIncident(paused));
  },
});
const live = config.discord.fake
  ? null
  : await connectDiscord({
      token: config.discord.token,
      guildId: config.guildId,
      log,
      onInvalidResponse: (status) => queue.invalidResponse(status),
      onGatewayState: (state) => {
        gateway[state]();
      },
    });
const discord = queuedDiscord(live?.discord ?? new FakeDiscord(), queue);
const incidents = createIncidents({
  discord: discord.as("interactive"),
  clock: systemClock,
  log,
  channelId: config.channels.error,
});
reportIncident = (incident) => {
  incidents.report(incident);
};
announce = (incident) => incidents.flushNow(incident, EXIT_POST_MS);
const bot = await createApp(
  {
    config,
    clock: systemClock,
    log,
    db,
    discord,
  },
  {
    incidents,
    running: {
      version,
      startedAt,
      gateway: () => {
        if (live === null) return { kind: "none" };
        const since = gateway.disconnectedSince();
        return since === undefined
          ? { kind: "connected" }
          : { kind: "reconnecting", since };
      },
      pausedUntil: () => queue.pausedUntilAt(),
    },
  },
);
stopWork = () => {
  void bot.app.actions.stop();
};
shutdown = stop;
stopIngress =
  live?.listen({
    interaction: (ix) => bot.router.ingress(ix),
    memberEvent: (event) => bot.memberEvent(event),
  }) ?? (() => undefined);

bot.app.actions.start();
await bot.readyReviews();
if (!stopping) goLive();

function goLive(): void {
  const schedulePrune = (delayMs: number) => {
    pruneTimer = setTimeout(prune, delayMs);
  };
  const prunes = streak((incident) => incidents.report(incident), {
    key: "prune",
    down: {
      severity: "warning",
      title: "The daily cleanup keeps failing",
      body: "Recording the daily prune of old actions or the daily summary failed 3 times in a row; I try again every 5 minutes.",
      todo: "Old actions pile up and no daily summary is posted until it works; the log has the error.",
    },
  });
  function prune(): void {
    submitPrune(bot.app)
      .then(() => submitDigest(bot.app))
      .then(
        () => {
          prunes.succeeded();
          schedulePrune(PRUNE_EVERY_MS);
        },
        (error: unknown) => {
          prunes.failed();
          log.error(
            { err: error, retryInMs: PRUNE_RETRY_MS },
            "The daily prune or summary was not recorded; retrying",
          );
          schedulePrune(PRUNE_RETRY_MS);
        },
      );
  }
  prune();
  bot.tracker.start();
  writeFileSync(READY_FILE, `${process.pid}\n`);
  incidents.report(readyIncident(version));
  log.info(
    {
      version,
      discord: live === null ? "fake" : "live",
      divisions: bot.app.divisions.list().length,
      readyFile: READY_FILE,
    },
    "Ready: ingress on",
  );
  if (live !== null) {
    bot.selfCheck.run().then(
      (findings) => {
        log.info({ problems: findings.length }, "Setup check done");
      },
      (error: unknown) => {
        log.error({ err: error }, "Setup check could not run");
      },
    );
  }
}

async function stop(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  stopIngress();
  notReady();
  log.info({ signal }, "Stopping: ingress off");
  gateway.stop();
  clearTimeout(pruneTimer);
  const [unfinished] = await Promise.all([
    live?.settled(INGRESS_SETTLE_MS) ?? 0,
    bot.settleMemberEvents(),
  ]);
  if (unfinished > 0) {
    log.warn(
      { unfinished },
      "Stopping with interactions or member events still being handled",
    );
  }
  bot.stop();
  await bot.tracker.stop();
  const handedBack = await bot.app.actions.stop();
  await incidents.flushNow(stoppingIncident(version, handedBack), EXIT_POST_MS);
  if (crashed !== undefined) await crashed;
  await live?.destroy();
  await db.close();
  if (crashed !== undefined) await crashed;
  log.info("Stopped");
  process.exit(0);
}
