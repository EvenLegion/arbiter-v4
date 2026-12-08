import { UserError } from "./actions/errors.ts";
import type { ActionDefinition } from "./actions/steps.ts";
import { createActions, type Actions } from "./actions/worker.ts";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/client.ts";
import type { MemberEvent } from "./discord/interactions.ts";
import type { Discord } from "./discord/port.ts";
import { createRouter, type Router } from "./discord/router.ts";
import { divisionCollisions } from "./features/badges/policy.ts";
import { createTracker, type Tracker } from "./features/events/tracker.ts";
import { actions as definitions, routes } from "./features/index.ts";
import { memberEventAction } from "./features/members/actions.ts";
import {
  createDivisionCache,
  DIVISION_REFRESH_MS,
  type DivisionCache,
} from "./features/members/divisions.ts";
import { createEchoFilter } from "./features/members/echo.ts";
import { allows } from "./features/members/policy.ts";
import { reviewReady } from "./features/review/actions.ts";
import { unreadyReviews } from "./features/review/store.ts";
import { createIncidents, type Incidents } from "./incidents/reporter.ts";
import { createSelfCheck, type SelfCheck } from "./incidents/self-check.ts";
import type { Log } from "./log.ts";

const SYSTEM = { source: "system" } as const;

export interface App {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly db: Db;
  readonly discord: Discord;
  readonly divisions: DivisionCache;
  readonly incidents: Incidents;
  readonly actions: Actions;
}

export interface Bot {
  readonly app: App;
  readonly router: Router;
  readonly tracker: Tracker;
  memberEvent(event: MemberEvent): Promise<void>;
  readyReviews(): Promise<void>;
  readonly selfCheck: SelfCheck;
  stop(): void;
}

export async function createApp(
  parts: Omit<App, "divisions" | "incidents" | "actions">,
  options: {
    readonly actions?: readonly ActionDefinition[];
    readonly incidents?: Incidents;
  } = {},
): Promise<Bot> {
  const divisions = createDivisionCache(parts.db, parts.clock);
  await divisions.load();
  const collisions = divisionCollisions(
    parts.config.badges,
    divisions.list().map((d) => d.discordRoleId),
  );
  if (collisions.length > 0) {
    const named = collisions.map((c) => `${c.label} (${c.roleId})`);
    throw new Error(
      `Badge role IDs that are also division roles: ${named.join(", ")}`,
    );
  }
  const echoes = createEchoFilter(parts.clock);
  const discord = echoes.watch(parts.discord);
  const incidents =
    options.incidents ??
    createIncidents({
      discord: parts.discord.as("interactive"),
      clock: parts.clock,
      log: parts.log,
      channelId: parts.config.channels.error,
    });
  const services = { ...parts, discord, divisions, incidents };
  const tracker = createTracker(services);
  const events = (kind: string) => {
    if (kind.startsWith("event.")) tracker.refresh();
  };
  const actions = createActions(services, options.actions ?? definitions, {
    settled: events,
    committed: events,
  });
  const app: App = { ...services, actions };
  const refresh = setInterval(() => {
    divisions.load().catch((error: unknown) => {
      app.log.error(
        { err: error },
        "Division refresh failed; keeping the last loaded divisions",
      );
    });
  }, DIVISION_REFRESH_MS);
  const router = createRouter({
    app,
    routes,
    authorize: (actor, requirement) =>
      allows(divisions.capabilities(actor.roleIds), requirement),
    recordAction: actions.record,
  });
  const memberEvent = async (event: MemberEvent) => {
    const recorded = memberEventAction(event, echoes);
    if (recorded === null) return;
    const { kind, input, dedupeKey } = recorded;
    try {
      await actions.submit(kind, input, { source: "event", dedupeKey });
    } catch (error) {
      app.log.error(
        { err: error, kind, userId: event.member.userId },
        "Member event not recorded; nothing was changed",
      );
    }
  };
  const readyReviews = async () => {
    for (const eventId of await unreadyReviews(app.db, app.clock.now())) {
      try {
        await actions.submit(reviewReady.kind, { eventId }, SYSTEM);
      } catch (error) {
        if (!(error instanceof UserError)) throw error;
        app.log.info(
          { eventId, reason: error.message },
          "Review already being readied",
        );
      }
    }
  };
  const stop = () => {
    clearInterval(refresh);
    incidents.stop();
  };
  const selfCheck = createSelfCheck({
    discord: parts.discord,
    config: parts.config,
    clock: parts.clock,
    log: parts.log,
    divisions: () => divisions.list(),
    report: (incident) => {
      incidents.report(incident);
    },
  });
  return { app, router, tracker, memberEvent, readyReviews, selfCheck, stop };
}
