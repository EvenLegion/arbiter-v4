import { expect, test } from "vitest";
import type { Shown } from "./store.ts";
import { showView } from "./view.ts";

const at = new Date("2026-01-01T00:00:00Z");

test("an action waiting to try again shows its steps so far and its next attempt", () => {
  const row: Shown = {
    id: 12,
    kind: "rank.sync",
    status: "QUEUED",
    actorDiscordUserId: "5",
    createdAt: at,
    source: "command",
    attempts: 1,
    maxAttempts: 5,
    cancelRequestedAt: null,
    runAt: new Date(at.getTime() + 30_000),
    startedAt: at,
    retries: 0,
    retriedByDiscordUserId: null,
    lastError: "Discord or the database did not respond.",
    finishedAt: null,
    reportDeliveredVia: null,
    report: null,
    steps: {
      save: { status: "done", label: "Ranks saved", seq: 0 },
    },
  };
  const content =
    showView(row, { role: { DONE: 40, PENDING: 60 } }).content ?? "";
  expect(content).toContain("Items of step `role`: 40 done, 60 left.");
  expect(content).toContain(
    "Paused; carries on <t:1767225630:R> (attempt 2 of 5).",
  );
  expect(content).toContain(
    "Last stop: Discord or the database did not respond.",
  );
  expect(content).toContain("`/staff actions cancel action:12`");
  expect(content).toContain("Ranks saved: done.");
});
