import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Incident } from "./render.ts";
import { GATEWAY_DOWN_MS, gatewayWatch, streak } from "./watch.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-08T00:00:00Z") });
});

afterEach(() => {
  vi.useRealTimers();
});

test("a gateway down over 60 s posts once and posts again when it is back; a short drop posts nothing", () => {
  const posted: Incident[] = [];
  const watch = gatewayWatch(
    (incident) => posted.push(incident),
    () => new Date(),
  );
  watch.down();
  vi.advanceTimersByTime(10_000);
  watch.up();
  vi.advanceTimersByTime(GATEWAY_DOWN_MS);
  expect(posted).toEqual([]);

  watch.down();
  watch.down();
  vi.advanceTimersByTime(GATEWAY_DOWN_MS + 1_000);
  watch.up();
  expect(posted.map((incident) => incident.key)).toEqual([
    "gateway",
    "gateway:back",
  ]);

  watch.down();
  vi.advanceTimersByTime(GATEWAY_DOWN_MS + 1_000);
  watch.replaced();
  expect(posted.map((incident) => incident.key).slice(2)).toEqual([
    "gateway",
    "gateway:replaced",
  ]);
  expect(posted.at(-1)?.body).toContain("were missed");
});

test("a job posts on its third failure in a row and once when it works again", () => {
  const posted: Incident[] = [];
  const jobs = streak((incident) => posted.push(incident), {
    key: "claim",
    down: { severity: "error", title: "Down" },
    back: { severity: "info", title: "Back" },
  });
  jobs.failed();
  jobs.failed();
  jobs.succeeded();
  jobs.failed();
  jobs.failed();
  expect(posted).toEqual([]);
  jobs.failed();
  jobs.failed();
  jobs.succeeded();
  expect(posted.map((incident) => incident.key)).toEqual([
    "claim",
    "claim:back",
  ]);
});
