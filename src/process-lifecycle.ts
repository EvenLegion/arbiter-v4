import {
  crashIncident,
  EXIT_POST_MS,
  stoppingIncident,
} from "./incidents/lifecycle.ts";
import type { Incident } from "./incidents/render.ts";
import type { Log } from "./log.ts";

const nothing = () => undefined;

export interface Instance {
  readonly openIngress: () => () => void;
  readonly start: () => Promise<void>;
  readonly goLive: () => void;
  readonly wentLive: () => void;
  readonly abandonWork: () => void;
  readonly stopTimers: () => void;
  readonly settle: () => Promise<number>;
  readonly stopWork: () => Promise<number>;
  readonly close: () => Promise<void>;
}

export interface ProcessLifecycle {
  readonly announceWith: (
    announce: (incident: Incident, withinMs: number) => Promise<void>,
  ) => void;
  readonly crash: (what: string) => (error: unknown) => void;
  readonly signal: (signal: NodeJS.Signals) => void;
  readonly run: (instance: Instance) => Promise<void>;
}

export function createProcessLifecycle(deps: {
  readonly log: Log;
  readonly version: string;
  readonly exit: (code: number) => void;
  readonly ready: { readonly mark: () => void; readonly clear: () => void };
}): ProcessLifecycle {
  const { log, version, exit, ready } = deps;
  let announce:
    ((incident: Incident, withinMs: number) => Promise<void>) | undefined;
  let instance: Instance | undefined;
  let stopIngress: () => void = nothing;
  let crashed: Promise<void> | undefined;
  let stopping = false;
  const crash = (what: string) => (error: unknown) => {
    ready.clear();
    log.fatal({ err: error }, `${what}; exiting`);
    if (crashed !== undefined) return;
    if (announce === undefined) {
      exit(1);
      return;
    }
    stopIngress();
    instance?.abandonWork();
    setTimeout(() => exit(1), EXIT_POST_MS + 500).unref();
    crashed = announce(crashIncident(version, error), EXIT_POST_MS).finally(
      () => {
        exit(1);
      },
    );
  };
  const stop = async (running: Instance, signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    stopIngress();
    ready.clear();
    log.info({ signal }, "Stopping: ingress off");
    running.stopTimers();
    const unfinished = await running.settle();
    if (unfinished > 0) {
      log.warn(
        { unfinished },
        "Stopping with interactions or member events still being handled",
      );
    }
    const handedBack = await running.stopWork();
    await announce?.(stoppingIncident(version, handedBack), EXIT_POST_MS);
    if (crashed !== undefined) await crashed;
    await running.close();
    if (crashed !== undefined) await crashed;
    log.info("Stopped");
    exit(0);
  };
  const signal = (received: NodeJS.Signals) => {
    if (instance !== undefined) {
      void stop(instance, received);
      return;
    }
    ready.clear();
    log.info(
      { signal: received },
      "Stopping during startup, before any work was taken",
    );
    exit(0);
  };
  const run = async (next: Instance) => {
    instance = next;
    stopIngress = next.openIngress();
    await next.start();
    if (stopping) return;
    next.goLive();
    ready.mark();
    next.wentLive();
  };
  return {
    announceWith: (next) => {
      announce = next;
    },
    crash,
    signal,
    run,
  };
}
