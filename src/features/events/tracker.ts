import { eq, inArray } from "drizzle-orm";
import type { Clock } from "../../clock.ts";
import type { Config } from "../../config.ts";
import type { Db } from "../../db/client.ts";
import { event, eventChannel } from "../../db/schema/index.ts";
import { DiscordError, type Discord, type Member } from "../../discord/port.ts";
import { classify } from "../../actions/errors.ts";
import type { Incidents } from "../../incidents/reporter.ts";
import type { Log } from "../../log.ts";
import { FALLBACK_POLL_MS, STARTUP_WINDOW_MS } from "../../actions/worker.ts";
import { ensureUsers } from "../members/store.ts";
import { isDue, runsTooLong, TRACKED_KINDS, voiceSnapshot } from "./policy.ts";
import { tickEvent } from "./tick.sql.ts";

export const CHECK_MS = 5_000;

const tickCause = (error: unknown) =>
  error instanceof DiscordError
    ? "Discord refused a request"
    : classify(error).kind === "transient"
      ? "database did not respond"
      : "unexpected error";
export const STARTUP_RELOAD_MS = 60_000;
const RETRIES = 2;
const OVERDUE =
  "Event still active after twice its expected duration plus an hour; end or cancel it";

export interface Tracker {
  start(): void;
  stop(): Promise<void>;
  reload(): Promise<void>;
  refresh(): void;
  check(): Promise<void>;
  active(): readonly ActiveEvent[];
}

export interface ActiveEvent {
  readonly id: number;
  readonly name: string;
  readonly lastTickAt: Date;
}

interface Tracked {
  readonly id: number;
  name: string;
  lastTickAt: Date;
  channelIds: readonly string[];
  retry?: {
    readonly sample: readonly Member[];
    readonly channels: number;
    readonly at: Date;
    readonly failures: number;
  };
}

export function createTracker(deps: {
  readonly db: Db;
  readonly discord: Discord;
  readonly clock: Clock;
  readonly log: Log;
  readonly config: Config;
  readonly incidents: Pick<Incidents, "report">;
}): Tracker {
  const { db, discord, clock, log, incidents } = deps;
  const seconds = deps.config.events.trackingIntervalSeconds;
  const startupReloadMs = Math.min(STARTUP_RELOAD_MS, seconds * 1_000);
  let events = new Map<number, Tracked>();
  const seen = new Set<string>();
  const missing = new Set<string>();
  const overdue = new Set<number>();
  const timers = new Set<NodeJS.Timeout>();
  const pending = new Set<Promise<void>>();
  let started = false;
  let loading: Promise<void> | undefined;
  let queued: Promise<void> | undefined;

  function reload(): Promise<void> {
    if (loading === undefined) {
      loading = read().finally(() => {
        loading = undefined;
      });
      return loading;
    }
    const next = () => {
      queued = undefined;
      return reload();
    };
    queued ??= loading.then(next, next);
    return queued;
  }

  async function read(): Promise<void> {
    const rows = await db.query.event.findMany({
      where: eq(event.state, "ACTIVE"),
      columns: {
        id: true,
        name: true,
        trackingLastTickAt: true,
        startedAt: true,
        expectedEventDuration: true,
      },
      with: {
        channels: {
          columns: { channelId: true },
          where: inArray(eventChannel.kind, [...TRACKED_KINDS]),
        },
      },
    });
    const next = new Map<number, Tracked>();
    const now = clock.now();
    for (const row of rows) {
      if (
        !overdue.has(row.id) &&
        runsTooLong(row.startedAt, row.expectedEventDuration, now)
      ) {
        overdue.add(row.id);
        log.warn({ eventId: row.id }, OVERDUE);
      }
      const lastTickAt = row.trackingLastTickAt ?? row.startedAt;
      if (lastTickAt === null) continue;
      const tracked = events.get(row.id) ?? {
        id: row.id,
        name: row.name,
        lastTickAt,
        channelIds: [],
      };
      tracked.name = row.name;
      tracked.channelIds = row.channels.map((c) => c.channelId);
      if (lastTickAt > tracked.lastTickAt) tracked.lastTickAt = lastTickAt;
      next.set(row.id, tracked);
    }
    events = next;
  }

  function background(what: string, work: () => Promise<void>): void {
    const run = work()
      .catch((error: unknown) => {
        log.error({ err: error }, `${what} failed; the next run retries`);
      })
      .finally(() => pending.delete(run));
    pending.add(run);
  }

  async function sample(
    tracked: Tracked,
    channelIds: readonly string[],
  ): Promise<Member[]> {
    const lists: (Member[] | null)[] = [];
    for (const channelId of channelIds) {
      const members = await discord.voiceMembers(channelId);
      const key = `${tracked.id}:${channelId}`;
      if (members !== null) missing.delete(key);
      else if (!missing.has(key)) {
        missing.add(key);
        log.warn({ eventId: tracked.id, channelId }, "Tracked channel missing");
        incidents.report({
          key: `tracked-channel:${tracked.id}:${channelId}`,
          severity: "warning",
          title: `A tracked channel no longer exists · ${tracked.name}`,
          body: `**${tracked.name}** tracks a channel that no longer exists (${channelId}). Attendance there is not counted.`,
          todo: "If the event is still running, add the channel people moved to with `/event add-channel` and ask them to join it; if it is over, end it.",
        });
      }
      lists.push(members);
    }
    return voiceSnapshot(lists);
  }

  async function tick(tracked: Tracked, checkedAt: Date): Promise<void> {
    const now = tracked.retry?.at ?? checkedAt;
    let present = tracked.retry?.sample;
    const channelIds = tracked.channelIds;
    const channels = tracked.retry?.channels ?? channelIds.length;
    if (present === undefined && !discord.gatewayReady()) return;
    try {
      present ??= await sample(tracked, channelIds);
      const unseen = present.filter((member) => !seen.has(member.userId));
      if (unseen.length > 0) {
        await ensureUsers(db, unseen);
        for (const member of unseen) seen.add(member.userId);
      }
      const result = await tickEvent(db, {
        eventId: tracked.id,
        now,
        intervalSeconds: seconds,
        channels,
        discordUserIds: present.map((member) => member.userId),
      });
      delete tracked.retry;
      if (!result.active) events.delete(tracked.id);
      else if (result.stale) await reload();
      if (result.lastTickAt !== null) tracked.lastTickAt = result.lastTickAt;
      log.debug({ eventId: tracked.id, ...result }, "Attendance tick");
    } catch (error) {
      const failures = (tracked.retry?.failures ?? 0) + 1;
      if (present !== undefined && failures <= RETRIES) {
        tracked.retry = { sample: present, channels, at: now, failures };
        log.warn({ err: error, eventId: tracked.id }, "Tick failed; retrying");
        return;
      }
      delete tracked.retry;
      log.error({ err: error, eventId: tracked.id }, "Tick failed; dropped");
      incidents.report({
        key: `tick:${tracked.id}`,
        severity: "error",
        title: `Attendance not confirmed · ${tracked.name}`,
        body: `I could not confirm attendance for **${tracked.name}** (${tickCause(error)}). It may still be credited on a later check.`,
        todo: "Check the attendance at review before submitting it.",
      });
    }
  }

  async function check(): Promise<void> {
    for (const tracked of events.values()) {
      const now = clock.now();
      if (isDue(tracked.lastTickAt, now, seconds)) await tick(tracked, now);
    }
  }

  function later(delayMs: number, fire: () => void): void {
    if (!started) return;
    const handle = setTimeout(() => {
      timers.delete(handle);
      fire();
    }, delayMs);
    handle.unref();
    timers.add(handle);
  }

  function reloads(startedAt: number): void {
    const young = clock.now().getTime() - startedAt < STARTUP_WINDOW_MS;
    later(young ? startupReloadMs : FALLBACK_POLL_MS, () => {
      background("Reloading active events", reload);
      reloads(startedAt);
    });
  }

  function checks(): void {
    later(CHECK_MS, () => {
      background("Attendance check", () => check().finally(checks));
    });
  }

  return {
    active: () =>
      [...events.values()].map(({ id, name, lastTickAt }) => ({
        id,
        name,
        lastTickAt,
      })),
    start() {
      started = true;
      background("Loading active events", reload);
      reloads(clock.now().getTime());
      checks();
    },
    async stop() {
      started = false;
      for (const handle of timers) clearTimeout(handle);
      await Promise.all(pending);
    },
    reload,
    refresh() {
      if (started) background("Reloading active events", reload);
    },
    check,
  };
}
