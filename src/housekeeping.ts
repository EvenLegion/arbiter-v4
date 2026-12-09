import type { App } from "./app.ts";
import {
  PRUNE_EVERY_MS,
  PRUNE_RETRY_MS,
  submitDigest,
  submitPrune,
} from "./features/admin/actions.ts";
import { DIVISION_REFRESH_MS } from "./features/members/divisions.ts";
import type { Incident } from "./incidents/render.ts";
import { streak } from "./incidents/watch.ts";

export interface Housekeeping {
  start(): void;
  stop(): void;
}

export function createHousekeeping(app: App): Housekeeping {
  const { divisions, incidents, log } = app;
  const report = (incident: Incident) => {
    incidents.report(incident);
  };
  const refreshes = streak(report, {
    key: "division-refresh",
    down: {
      severity: "warning",
      title: "Division refresh keeps failing",
      body: "The hourly reload of the division list failed 3 times in a row. I keep using the list I loaded last.",
      todo: "A division added or changed since then is not seen until a reload works; the log has the error.",
    },
  });
  const prunes = streak(report, {
    key: "prune",
    down: {
      severity: "warning",
      title: "The daily cleanup keeps failing",
      body: "Recording the daily prune of old actions or the daily summary failed 3 times in a row; I try again every 5 minutes.",
      todo: "Old actions pile up and no daily summary is posted until it works; the log has the error.",
    },
  });
  let running = false;
  let refresh: NodeJS.Timeout | undefined;
  let pruneTimer: NodeJS.Timeout | undefined;
  const refreshDivisions = () => {
    divisions.load().then(
      () => refreshes.succeeded(),
      (error: unknown) => {
        refreshes.failed();
        log.error(
          { err: error },
          "Division refresh failed; keeping the last loaded divisions",
        );
      },
    );
  };
  const schedulePrune = (delayMs: number) => {
    if (running) pruneTimer = setTimeout(prune, delayMs);
  };
  function prune(): void {
    submitPrune(app)
      .then(() => submitDigest(app))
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
  return {
    start() {
      if (running) return;
      running = true;
      refresh = setInterval(refreshDivisions, DIVISION_REFRESH_MS);
      prune();
    },
    stop() {
      running = false;
      clearInterval(refresh);
      clearTimeout(pruneTimer);
    },
  };
}
