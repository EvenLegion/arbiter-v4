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
import { packageVersion, readyIncident } from "./incidents/lifecycle.ts";
import type { Incident } from "./incidents/render.ts";
import { pausedIncident } from "./incidents/background.ts";
import { gatewayWatch } from "./incidents/watch.ts";
import { createIncidents } from "./incidents/reporter.ts";
import { createLog } from "./log.ts";
import { createProcessLifecycle } from "./process-lifecycle.ts";

const READY_FILE = join(tmpdir(), "arbiter-ready");
const INGRESS_SETTLE_MS = 5_000;

const config = loadConfig();
const log = createLog(config.logLevel);
const version = packageVersion();
const startedAt = new Date();
const notReady = () => rmSync(READY_FILE, { force: true });
notReady();

const lifecycle = createProcessLifecycle({
  log,
  version,
  exit: (code) => process.exit(code),
  ready: {
    mark: () => {
      writeFileSync(READY_FILE, `${process.pid}\n`);
    },
    clear: notReady,
  },
});
process.on("uncaughtException", lifecycle.crash("Uncaught exception"));
process.on("unhandledRejection", lifecycle.crash("Unhandled rejection"));
process.on("SIGTERM", lifecycle.signal);
process.on("SIGINT", lifecycle.signal);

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
  pingRoleId: config.errorPingRoleId,
});
reportIncident = (incident) => {
  incidents.report(incident);
};
lifecycle.announceWith((incident, withinMs) =>
  incidents.flushNow(incident, withinMs),
);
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
await lifecycle.run({
  openIngress: () =>
    live?.listen({
      interaction: (ix) => bot.router.ingress(ix),
      memberEvent: (event) => bot.memberEvent(event),
    }) ?? (() => undefined),
  start: async () => {
    bot.app.actions.start();
    await bot.readyReviews();
  },
  goLive: () => {
    bot.housekeeping.start();
    bot.tracker.start();
  },
  wentLive: () => {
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
  },
  abandonWork: () => {
    void bot.app.actions.stop();
  },
  stopTimers: () => {
    gateway.stop();
    bot.housekeeping.stop();
  },
  settle: async () => {
    const [unfinished] = await Promise.all([
      live?.settled(INGRESS_SETTLE_MS) ?? 0,
      bot.settleMemberEvents(),
    ]);
    return unfinished;
  },
  stopWork: async () => {
    bot.stop();
    await bot.tracker.stop();
    return bot.app.actions.stop();
  },
  close: async () => {
    await live?.destroy();
    await db.close();
  },
});
