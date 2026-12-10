import { createHash, randomUUID } from "node:crypto";
import type { Clock } from "../clock.ts";
import { DiscordError, type Discord } from "../discord/port.ts";
import type { Log } from "../log.ts";
import { renderIncident, type Incident, type Severity } from "./render.ts";

export const INCIDENT_LIMITS = {
  dedupeMs: 10 * 60_000,
  postsPerMinute: 5,
  backlog: 50,
  windows: 1_000,
  overflowTitles: 50,
  stormEveryMs: 5 * 60_000,
  failuresToSuspend: 3,
  suspendMs: 10 * 60_000,
  nonceSlotMs: 5 * 60_000,
  nonceLength: 25,
  historyMinutes: 60,
  historyTitles: 100,
} as const;

export const ERROR_CHANNEL_VARIABLE = "ERROR_CHANNEL_ID";

const CHANNEL_REFUSALS = new Set(["permission", "unknown_channel"]);

const OTHER_TITLES = "other problems";

export interface IncidentStatus {
  readonly configured: boolean;
  readonly suspendedSince: Date | null;
  readonly refusedAt: Date | null;
  readonly lastHour: readonly {
    readonly title: string;
    readonly count: number;
  }[];
}

export interface Incidents {
  report(incident: Incident): void;
  flushNow(incident: Incident, timeoutMs: number): Promise<void>;
  status(): IncidentStatus;
  stop(): void;
}

interface Queued {
  readonly incident: Incident;
  readonly nonce: string;
  readonly represents: number;
}

interface Window {
  readonly key: string;
  readonly title: string;
  readonly severity: Severity;
  readonly ref: string | undefined;
  readonly opened: number;
  readonly until: number;
  count: number;
}

const hash = (text: string) =>
  createHash("sha256")
    .update(text)
    .digest("base64url")
    .slice(0, INCIDENT_LIMITS.nonceLength);

export function slotNonce(key: string, at: number): string {
  return hash(`${key}:${Math.floor(at / INCIDENT_LIMITS.nonceSlotMs)}`);
}

export const nonceFor = (incident: Incident, at: number): string => {
  if (incident.nonce === undefined) return slotNonce(incident.key, at);
  return incident.nonce.length <= INCIDENT_LIMITS.nonceLength
    ? incident.nonce
    : hash(incident.nonce);
};

const ownNonce = (key: string) => hash(`${key}:${randomUUID()}`);

const times = (count: number) =>
  count === 1 ? "1 more time" : `${count} more times`;

const tally = (counts: Map<string, number>, title: string, limit: number) => {
  const name = counts.has(title) || counts.size < limit ? title : OTHER_TITLES;
  counts.set(name, (counts.get(name) ?? 0) + 1);
};

export function createIncidents(options: {
  readonly discord: Discord;
  readonly clock: Clock;
  readonly log: Log;
  readonly channelId: string | undefined;
  readonly pingRoleId?: string | undefined;
}): Incidents {
  const { discord, clock, log, channelId, pingRoleId } = options;
  const now = () => clock.now().getTime();
  const windows = new Map<string, Window>();
  const timers = new Set<NodeJS.Timeout>();
  const backlog: Queued[] = [];
  const overflow = new Map<string, number>();
  const history = new Map<number, Map<string, number>>();
  let overflowSince: number | null = null;
  let posted: number[] = [];
  let sending = false;
  let waking = false;
  let sweeping = false;
  let failures = 0;
  let failedCount = 0;
  let refusedAt: number | null = null;
  let suspendedSince: number | null = null;
  let missed = 0;
  let refusalLogged = false;
  let stopped = false;

  const later = (delayMs: number, run: () => void) => {
    const handle = setTimeout(
      () => {
        timers.delete(handle);
        run();
      },
      Math.max(0, delayMs),
    );
    handle.unref();
    timers.add(handle);
  };

  const enqueue = (incident: Incident) => {
    if (suspendedSince !== null) {
      missed += 1;
      return;
    }
    if (backlog.length >= INCIDENT_LIMITS.backlog) {
      overflowSince ??= now();
      tally(overflow, incident.title, INCIDENT_LIMITS.overflowTitles);
      return;
    }
    backlog.push({ incident, nonce: nonceFor(incident, now()), represents: 1 });
    pump();
  };

  const storm = (): Queued | undefined => {
    if (overflow.size === 0) return undefined;
    const counts = [...overflow].toSorted((a, b) => b[1] - a[1]);
    overflow.clear();
    overflowSince = null;
    const total = counts.reduce((sum, [, count]) => sum + count, 0);
    const incident: Incident = {
      key: "incidents:storm",
      severity: "error",
      title: `${total} more problems than I could post`,
      body: counts.map(([title, count]) => `${count}× ${title}`).join("\n"),
      todo: "Each one is in the log.",
    };
    return { incident, nonce: ownNonce(incident.key), represents: total };
  };

  const send = async ({ incident, nonce }: Queued) => {
    await discord.sendMessage(
      channelId ?? "",
      renderIncident(incident, pingRoleId),
      {
        nonce,
      },
    );
  };

  const logRefusal = (error: unknown) => {
    if (refusalLogged) return;
    refusalLogged = true;
    log.error(
      { err: error, variable: ERROR_CHANNEL_VARIABLE, channelId },
      `The error channel (${ERROR_CHANNEL_VARIABLE}) refused a post; check that it exists and that I can view it, send messages, embed links and attach files there`,
    );
  };

  const suspend = () => {
    suspendedSince ??= now();
    missed += backlog.length;
    backlog.length = 0;
    for (const count of overflow.values()) missed += count;
    overflow.clear();
    overflowSince = null;
    log.error(
      {
        variable: ERROR_CHANNEL_VARIABLE,
        channelId,
        resumeInMs: INCIDENT_LIMITS.suspendMs,
      },
      `The error channel (${ERROR_CHANNEL_VARIABLE}) refused ${INCIDENT_LIMITS.failuresToSuspend} posts in a row; posting is suspended`,
    );
    later(INCIDENT_LIMITS.suspendMs, probe);
  };

  const failed = (error: unknown, incident: Incident) => {
    failures += 1;
    const refused =
      error instanceof DiscordError && CHANNEL_REFUSALS.has(error.kind);
    if (refused) {
      refusedAt = now();
      logRefusal(error);
    } else {
      const { key, title, ref } = incident;
      log.warn({ err: error, key, title, ref }, "Incident not posted");
    }
  };

  const quiet = (error: unknown) => {
    log.error({ err: error }, "The incident reporter failed");
  };

  function probe(): void {
    if (stopped) return;
    const count = missed;
    const incident: Incident = {
      key: "incidents:resumed",
      severity: "warning",
      title: "The error channel was unreachable",
      body: `${count} ${count === 1 ? "problem was" : "problems were"} only logged.`,
    };
    const queued = { incident, nonce: ownNonce(incident.key), represents: 0 };
    posted.push(now());
    send(queued)
      .then(
        () => {
          suspendedSince = null;
          refusedAt = null;
          failures = 0;
          failedCount = 0;
          refusalLogged = false;
          const late = missed - count;
          missed = 0;
          if (late > 0) {
            log.warn(
              { count: late },
              "Incidents only logged while the error channel recovered",
            );
          }
          pump();
        },
        (error: unknown) => {
          failed(error, incident);
          later(INCIDENT_LIMITS.suspendMs, probe);
        },
      )
      .catch(quiet);
  }

  function pump(): void {
    if (sending || stopped || suspendedSince !== null) return;
    const at = now();
    const stormDue =
      overflowSince !== null &&
      (backlog.length === 0 ||
        at - overflowSince >= INCIDENT_LIMITS.stormEveryMs);
    if (backlog.length === 0 && !stormDue) return;
    posted = posted.filter((when) => when > at - 60_000);
    const oldest = posted[0];
    if (
      posted.length >= INCIDENT_LIMITS.postsPerMinute &&
      oldest !== undefined
    ) {
      if (waking) return;
      waking = true;
      later(oldest + 60_000 - at, () => {
        waking = false;
        pump();
      });
      return;
    }
    const next = stormDue ? storm() : backlog.shift();
    if (next === undefined) return;
    posted.push(at);
    sending = true;
    send(next)
      .then(
        () => {
          failures = 0;
          failedCount = 0;
          refusedAt = null;
          refusalLogged = false;
        },
        (error: unknown) => {
          failed(error, next.incident);
          failedCount += next.represents;
          if (failures >= INCIDENT_LIMITS.failuresToSuspend) {
            missed += failedCount;
            failedCount = 0;
            suspend();
          }
        },
      )
      .finally(() => {
        sending = false;
        pump();
      })
      .catch(quiet);
  }

  const remember = (title: string) => {
    const minute = Math.floor(now() / 60_000);
    for (const bucket of history.keys()) {
      if (bucket <= minute - INCIDENT_LIMITS.historyMinutes) {
        history.delete(bucket);
      }
    }
    const counts = history.get(minute) ?? new Map<string, number>();
    history.set(minute, counts);
    tally(counts, title, INCIDENT_LIMITS.historyTitles);
  };

  const close = (window: Window) => {
    windows.delete(window.key);
    if (window.count === 0) return;
    if (suspendedSince !== null) {
      missed += window.count;
      return;
    }
    const since = Math.floor(window.opened / 1000);
    enqueue({
      key: `${window.key}:repeats`,
      severity: window.severity,
      title: window.title,
      ...(window.ref === undefined ? {} : { ref: window.ref }),
      repeats: `This happened ${times(window.count)} since <t:${since}:t>.`,
    });
  };

  function sweep(): void {
    sweeping = false;
    const at = now();
    for (const window of windows.values()) {
      if (window.until > at) {
        sweeping = true;
        later(window.until - at, sweep);
        return;
      }
      close(window);
    }
  }

  const watch = (incident: Incident) => {
    if (windows.size >= INCIDENT_LIMITS.windows) return;
    const opened = now();
    windows.set(incident.key, {
      key: incident.key,
      title: incident.title,
      severity: incident.severity,
      ref: incident.ref,
      opened,
      until: opened + INCIDENT_LIMITS.dedupeMs,
      count: 0,
    });
    if (sweeping) return;
    sweeping = true;
    later(INCIDENT_LIMITS.dedupeMs, sweep);
  };

  return {
    report(incident) {
      if (channelId === undefined || stopped) return;
      if (incident.severity !== "info") remember(incident.title);
      if (suspendedSince !== null) {
        missed += 1;
        return;
      }
      const open = windows.get(incident.key);
      if (open !== undefined) {
        open.count += 1;
        return;
      }
      watch(incident);
      enqueue(incident);
    },
    async flushNow(incident, timeoutMs) {
      if (channelId === undefined) return;
      if (incident.severity !== "info") remember(incident.title);
      const queued = {
        incident,
        nonce: nonceFor(incident, now()),
        represents: 1,
      };
      const sent = send(queued).then(
        () => "sent" as const,
        (error: unknown) => {
          failed(error, incident);
          return "failed" as const;
        },
      );
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => {
          resolve("late");
        }, timeoutMs);
      });
      const result = await Promise.race([sent, late]);
      clearTimeout(timer);
      if (result === "late") {
        log.warn(
          { key: incident.key, title: incident.title, timeoutMs },
          "Incident not confirmed before exiting",
        );
      }
    },
    status() {
      const since = Math.floor(now() / 60_000) - INCIDENT_LIMITS.historyMinutes;
      const counts = new Map<string, number>();
      for (const [minute, titles] of history) {
        if (minute <= since) continue;
        for (const [title, count] of titles) {
          counts.set(title, (counts.get(title) ?? 0) + count);
        }
      }
      return {
        configured: channelId !== undefined,
        suspendedSince:
          suspendedSince === null ? null : new Date(suspendedSince),
        refusedAt: refusedAt === null ? null : new Date(refusedAt),
        lastHour: [...counts].map(([title, count]) => ({ title, count })),
      };
    },
    stop() {
      stopped = true;
      for (const handle of timers) clearTimeout(handle);
      timers.clear();
      if (backlog.length > 0) {
        log.warn(
          { dropped: backlog.length },
          "Incidents not posted before stopping",
        );
      }
      backlog.length = 0;
    },
  };
}
