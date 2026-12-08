import { expect, test } from "vitest";
import { eventSessionState } from "../../db/schema/index.ts";
import {
  canTransition,
  holdsChannel,
  isExpectedDuration,
  pendingMessageId,
  pendingThreadId,
  reusableThread,
  SETUP_KIND,
} from "./policy.ts";

const ALLOWED = new Set([
  "DRAFT>ACTIVE",
  "DRAFT>CANCELLED",
  "ACTIVE>ENDED_PENDING_REVIEW",
  "ENDED_PENDING_REVIEW>FINALIZED_WITH_MERITS",
  "ENDED_PENDING_REVIEW>FINALIZED_NO_MERITS",
]);

test("only the event transitions v3 allows are allowed", () => {
  const states = eventSessionState.enumValues;
  const allowed = states.flatMap((from) =>
    states.filter((to) => canTransition(from, to)).map((to) => `${from}>${to}`),
  );
  expect(new Set(allowed)).toEqual(ALLOWED);
});

const setup = (status: "RUNNING" | "QUEUED" | "FAILED") => ({
  kind: SETUP_KIND,
  status,
});

test("a draft stops holding its channel once its setup ended without posting the thread summary", () => {
  const pending = {
    state: "DRAFT" as const,
    threadId: pendingThreadId(7),
    summaryMessageId: null,
  };
  expect(holdsChannel(pending, setup("RUNNING"))).toBe(true);
  expect(holdsChannel(pending, setup("QUEUED"))).toBe(true);
  expect(holdsChannel(pending, setup("FAILED"))).toBe(false);
  expect(holdsChannel(pending, undefined)).toBe(false);
  const threaded = { ...pending, threadId: "123" };
  expect(holdsChannel(threaded, undefined)).toBe(true);
  const unposted = { ...threaded, summaryMessageId: pendingMessageId(7) };
  expect(holdsChannel(unposted, setup("RUNNING"))).toBe(true);
  expect(holdsChannel(unposted, setup("FAILED"))).toBe(false);
  expect(
    holdsChannel(unposted, { kind: "event.start", status: "FAILED" }),
  ).toBe(true);
  expect(
    holdsChannel({ ...threaded, summaryMessageId: "456" }, setup("FAILED")),
  ).toBe(true);
  expect(holdsChannel({ ...pending, state: "ACTIVE" }, setup("FAILED"))).toBe(
    true,
  );
});

test("a found thread is reused only when no event saved it and no other pending setup could own it", () => {
  const name = "Tier 1 | Op";
  const saved = { threadId: "9", name: "Op", tierName: "Tier 1" };
  const pending = { ...saved, threadId: pendingThreadId(3) };
  expect(reusableThread(["9"], name, [])).toBe("9");
  expect(reusableThread(["9"], name, [saved])).toBe(null);
  expect(reusableThread(["9", "8"], name, [saved])).toBe("8");
  expect(reusableThread(["8"], name, [pending])).toBe(null);
  expect(reusableThread(["8"], name, [{ ...pending, name: "Other" }])).toBe(
    "8",
  );
});

test("only v3's five expected durations are accepted", () => {
  expect([60, 90, 120, 150, 180].every(isExpectedDuration)).toBe(true);
  expect([0, 30, 59, 61, 75, 210, -60].some(isExpectedDuration)).toBe(false);
});
