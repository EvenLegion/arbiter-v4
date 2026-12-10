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
import { OFFERED_TIERS, tierDrift } from "./features/events/policy.ts";
import { storedTiers } from "./features/events/store.ts";
import { createTracker, type Tracker } from "./features/events/tracker.ts";
import { actions as definitions, routes } from "./features/index.ts";
import {
  createDivisionCache,
  type DivisionCache,
} from "./features/members/divisions.ts";
import { createEchoFilter } from "./features/members/echo.ts";
import { allows } from "./features/members/policy.ts";
import { reviewReady } from "./features/review/actions.ts";
import { unreadyReviews } from "./features/review/store.ts";
import { packageVersion } from "./incidents/lifecycle.ts";
import { createIncidents, type Incidents } from "./incidents/reporter.ts";
import type { Gateway, Snapshot } from "./features/admin/status.ts";
import { createSelfCheck, type SelfCheck } from "./incidents/self-check.ts";
import { createHousekeeping, type Housekeeping } from "./housekeeping.ts";
import { createMemberEventIntake } from "./member-event-intake.ts";
import type { Log } from "./log.ts";

const SYSTEM = { source: "system" } as const;
const TIER_DRIFT =
  "Event tiers in the database differ from the ones /event setup offers; a tier change needs a code change";

export interface App {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly db: Db;
  readonly discord: Discord;
  readonly divisions: DivisionCache;
  readonly incidents: Incidents;
  readonly actions: Actions;
  status(): Snapshot;
}

export interface Running {
  readonly version: string;
  readonly startedAt: Date;
  gateway(): Gateway;
  pausedUntil(): Date | null;
}

export interface Bot {
  readonly app: App;
  readonly router: Router;
  readonly tracker: Tracker;
  memberEvent(event: MemberEvent): Promise<void>;
  settleMemberEvents(): Promise<void>;
  readyReviews(): Promise<void>;
  readonly selfCheck: SelfCheck;
  readonly housekeeping: Housekeeping;
  stop(): void;
}

export async function createApp(
  parts: Omit<App, "divisions" | "incidents" | "actions" | "status">,
  options: {
    readonly actions?: readonly ActionDefinition[];
    readonly incidents?: Incidents;
    readonly running?: Running;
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
  const drift = tierDrift(OFFERED_TIERS, await storedTiers(parts.db));
  if (drift.length > 0) {
    parts.log.error({ tiers: drift }, TIER_DRIFT);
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
      pingRoleId: parts.config.errorPingRoleId,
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
  const running: Running = options.running ?? {
    version: packageVersion(),
    startedAt: parts.clock.now(),
    gateway: () => ({ kind: "none" }),
    pausedUntil: () => null,
  };
  const status = (): Snapshot => ({
    version: running.version,
    workerId: actions.workerId,
    startedAt: running.startedAt,
    gateway: running.gateway(),
    pausedUntil: running.pausedUntil(),
    events: tracker.active(),
    incidents: incidents.status(),
    setup: selfCheck.findings(),
  });
  const app: App = { ...services, actions, status };
  const router = createRouter({
    app,
    routes,
    authorize: (actor, requirement) =>
      allows(divisions.capabilities(actor.roleIds), requirement),
    recordAction: actions.record,
  });
  const { roleIds: badgeRoles, dividerRoleId } = parts.config.badges;
  const badgeRoleIds = [
    ...badgeRoles.values(),
    ...(dividerRoleId === null ? [] : [dividerRoleId]),
  ];
  const intake = createMemberEventIntake({
    actions,
    divisions,
    echoes,
    incidents,
    log: parts.log,
    badgeRoleIds,
  });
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
  const housekeeping = createHousekeeping(app);
  const stop = () => {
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
  return {
    app,
    router,
    tracker,
    memberEvent: intake.receive,
    settleMemberEvents: intake.settle,
    readyReviews,
    selfCheck,
    housekeeping,
    stop,
  };
}
