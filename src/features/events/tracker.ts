import { eq, inArray } from "drizzle-orm";
import type { Clock } from "../../clock.ts";
import type { Config } from "../../config.ts";
import type { Db } from "../../db/client.ts";
import { event, eventChannel } from "../../db/schema/index.ts";
import type { Discord, Member } from "../../discord/port.ts";
import type { Log } from "../../log.ts";
import { FALLBACK_POLL_MS, STARTUP_WINDOW_MS } from "../../actions/worker.ts";
import { ensureUsers } from "../members/store.ts";
import { isDue, TRACKED_KINDS, voiceSnapshot } from "./policy.ts";
import { tickEvent } from "./tick.sql.ts";

export const CHECK_MS = 5_000;
export const STARTUP_RELOAD_MS = 60_000;
const RETRIES = 2;

export interface Tracker {
  start(): void;
  stop(): Promise<void>;
  reload(): Promise<void>;
  refresh(): void;
  check(): Promise<void>;
}

interface Tracked {
  readonly id: number;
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
}): Tracker {
  const { db, discord, clock, log } = deps;
  const seconds = deps.config.events.trackingIntervalSeconds;
  const startupReloadMs = Math.min(STARTUP_RELOAD_MS, seconds * 1_000);
  let events = new Map<number, Tracked>();
  const seen = new Set<string>();
  const missing = new Set<string>();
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
      columns: { id: true, trackingLastTickAt: true, startedAt: true },
      with: {
        channels: {
          columns: { channelId: true },
          where: inArray(eventChannel.kind, [...TRACKED_KINDS]),
        },
      },
    });
    const next = new Map<number, Tracked>();
    for (const row of rows) {
      const lastTickAt = row.trackingLastTickAt ?? row.startedAt;
      if (lastTickAt === null) continue;
      const tracked = events.get(row.id) ?? {
        id: row.id,
        lastTickAt,
        channelIds: [],
      };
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
    }
  }

  async function check(): Promise<void> {
    const now = clock.now();
    for (const tracked of events.values()) {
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
