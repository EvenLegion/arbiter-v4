import { setTimeout as delay } from "node:timers/promises";
import { MaybeRecorded, UserError } from "./actions/errors.ts";
import { retryTransient } from "./actions/retry-transient.ts";
import type { ActionDefinition } from "./actions/steps.ts";
import { createActions, type Actions } from "./actions/worker.ts";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/client.ts";
import type { MemberEvent } from "./discord/interactions.ts";
import type { Discord } from "./discord/port.ts";
import { failureReason } from "./discord/replies.ts";
import { causeKind, createRouter, type Router } from "./discord/router.ts";
import { divisionCollisions } from "./features/badges/policy.ts";
import { OFFERED_TIERS, tierDrift } from "./features/events/policy.ts";
import { storedTiers } from "./features/events/store.ts";
import { createTracker, type Tracker } from "./features/events/tracker.ts";
import { actions as definitions, routes } from "./features/index.ts";
import { memberEventAction } from "./features/members/actions.ts";
import {
  createDivisionCache,
  DIVISION_REFRESH_MS,
  type DivisionCache,
} from "./features/members/divisions.ts";
import { createEchoFilter } from "./features/members/echo.ts";
import { allows, reconcilesFor } from "./features/members/policy.ts";
import { reviewReady } from "./features/review/actions.ts";
import { unreadyReviews } from "./features/review/store.ts";
import { packageVersion } from "./incidents/lifecycle.ts";
import { createIncidents, type Incidents } from "./incidents/reporter.ts";
import type { Gateway, Snapshot } from "./features/admin/status.ts";
import { createSelfCheck, type SelfCheck } from "./incidents/self-check.ts";
import type { Incident } from "./incidents/render.ts";
import { streak } from "./incidents/watch.ts";
import type { Log } from "./log.ts";

const SYSTEM = { source: "system" } as const;
const TIER_DRIFT =
  "Event tiers in the database differ from the ones /event setup offers; a tier change needs a code change";

export const MEMBER_EVENT_RETRY_MS = [1_000, 5_000, 30_000] as const;
const SETTLE_MS = 10_000;

const retryable = (error: unknown) => error instanceof MaybeRecorded;

export function memberEventIncident(
  event: MemberEvent,
  error: unknown,
): Incident {
  const mention = `<@${event.member.userId}>`;
  const joined = event.type === "memberJoined";
  return {
    key: `member-event:${event.type}:${causeKind(error)}`,
    severity: "error",
    title: joined
      ? "A member join was not recorded"
      : "A role change was not recorded",
    triggeredBy: joined
      ? `A member joining: ${mention}`
      : `A role change on ${mention}`,
    cause: failureReason(error),
    todo: `${error instanceof MaybeRecorded ? `It may have been recorded for ${mention}; check \`/staff actions list\` first. If not, run` : `Nothing was changed for ${mention}. Run`} \`/staff rank sync\` and \`/staff nickname sync\`, each with \`member:\` ${mention} and \`apply:True\`. If this repeats for several members, run both without \`member:\` to cover everyone.`,
  };
}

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
  const refreshes = streak((incident) => incidents.report(incident), {
    key: "division-refresh",
    down: {
      severity: "warning",
      title: "Division refresh keeps failing",
      body: "The hourly reload of the division list failed 3 times in a row. I keep using the list I loaded last.",
      todo: "A division added or changed since then is not seen until a reload works; the log has the error.",
    },
  });
  const refresh = setInterval(() => {
    divisions.load().then(
      () => refreshes.succeeded(),
      (error: unknown) => {
        refreshes.failed();
        app.log.error(
          { err: error },
          "Division refresh failed; keeping the last loaded divisions",
        );
      },
    );
  }, DIVISION_REFRESH_MS);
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
  const stopped = Promise.withResolvers<void>();
  const pendingEvents = new Set<Promise<void>>();
  const wait = (ms: number) =>
    Promise.race([delay(ms, undefined, { ref: false }), stopped.promise]);
  const watched = async (event: MemberEvent) => {
    if (event.type !== "memberRolesChanged") return true;
    if (event.member.isBot || event.unknownBefore === true) return true;
    const changed = [...event.added, ...event.removed];
    const known = (list: readonly { discordRoleId: string | null }[]) => {
      const roles = new Set([
        ...list.map((d) => d.discordRoleId),
        ...badgeRoleIds,
      ]);
      return changed.every((roleId) => roles.has(roleId)) ? true : undefined;
    };
    await divisions.find(known);
    return reconcilesFor(divisions.list(), event, badgeRoleIds) !== "nothing";
  };
  const record = async (event: MemberEvent) => {
    try {
      const relevant = await retryTransient(
        () => watched(event),
        MEMBER_EVENT_RETRY_MS,
        wait,
      );
      if (!relevant) return;
      const recorded = memberEventAction(event, echoes);
      if (recorded === null) return;
      const { kind, input, dedupeKey } = recorded;
      await retryTransient(
        () => actions.submit(kind, input, { source: "event", dedupeKey }),
        MEMBER_EVENT_RETRY_MS,
        wait,
        retryable,
      );
    } catch (error) {
      app.log.error(
        { err: error, type: event.type, userId: event.member.userId },
        "Member event not recorded; nothing was changed",
      );
      incidents.report(memberEventIncident(event, error));
    }
  };
  const memberEvent = async (event: MemberEvent) => {
    const run = record(event).finally(() => pendingEvents.delete(run));
    pendingEvents.add(run);
    await run;
  };
  const settleMemberEvents = async () => {
    stopped.resolve();
    const settled = Promise.all(pendingEvents).then(() => true);
    const timedOut = delay(SETTLE_MS, false, { ref: false });
    if (!(await Promise.race([settled, timedOut]))) {
      app.log.error(
        { pending: pendingEvents.size },
        "Member events still not recorded at shutdown; they are lost",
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
  return {
    app,
    router,
    tracker,
    memberEvent,
    settleMemberEvents,
    readyReviews,
    selfCheck,
    stop,
  };
}
