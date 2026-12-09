import type { Incident } from "./render.ts";

export const STREAK = 3;
export const GATEWAY_DOWN_MS = 60_000;

type Report = (incident: Incident) => void;

const at = (date: Date) => `<t:${Math.floor(date.getTime() / 1000)}:t>`;

export interface Streak {
  failed(): void;
  succeeded(): void;
}

export function streak(
  report: Report,
  options: {
    readonly key: string;
    readonly down: Omit<Incident, "key">;
    readonly back?: Omit<Incident, "key">;
  },
): Streak {
  let failures = 0;
  return {
    failed() {
      failures += 1;
      if (failures === STREAK) report({ key: options.key, ...options.down });
    },
    succeeded() {
      const posted = failures >= STREAK;
      failures = 0;
      if (posted && options.back !== undefined) {
        report({ key: `${options.key}:back`, ...options.back });
      }
    },
  };
}

export interface GatewayWatch {
  down(): void;
  up(): void;
  replaced(): void;
  stop(): void;
  disconnectedSince(): Date | undefined;
}

export function gatewayWatch(report: Report, now: () => Date): GatewayWatch {
  let since: Date | undefined;
  let posted = false;
  let timer: NodeJS.Timeout | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  function settle(): string | undefined {
    const started = since;
    const reported = posted;
    clear();
    since = undefined;
    posted = false;
    if (!reported || started === undefined) return undefined;
    const minutes = Math.max(
      1,
      Math.round((now().getTime() - started.getTime()) / 60_000),
    );
    return `after a disconnect of about ${minutes} ${minutes === 1 ? "minute" : "minutes"}, since ${at(started)}`;
  }
  function up(): void {
    const outage = settle();
    if (outage === undefined) return;
    report({
      key: "gateway:back",
      severity: "info",
      title: "Connected to Discord again",
      body: `Back ${outage}. Discord resumed the session, so events from that time are delivered now.`,
    });
  }
  return {
    down() {
      if (since !== undefined) return;
      const started = now();
      since = started;
      timer = setTimeout(() => {
        timer = undefined;
        posted = true;
        report({
          key: "gateway",
          severity: "error",
          title: "Disconnected from Discord",
          body: `Disconnected from Discord since ${at(started)}. Commands, buttons and member events are not reaching me.`,
        });
      }, GATEWAY_DOWN_MS);
      timer.unref();
    },
    up,
    replaced() {
      const outage = settle();
      report({
        key: "gateway:replaced",
        severity: "warning",
        title: "Discord replaced my session",
        body:
          outage === undefined
            ? "Discord started a new gateway session, so events sent during the switch may have been missed."
            : `Connected again ${outage}, on a new gateway session, so events from that time were missed.`,
        todo: "If a member's roles or nickname look wrong, run `/staff rank sync` and `/staff nickname sync` with `member:`.",
      });
    },
    stop: clear,
    disconnectedSince: () => since,
  };
}
