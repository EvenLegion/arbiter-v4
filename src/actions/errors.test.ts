import { expect, test } from "vitest";
import { DiscordError } from "../discord/port.ts";
import {
  classify,
  MAX_ATTEMPTS,
  mayHaveCommitted,
  NOTHING_MORE,
  retry,
  RetryLater,
  UserError,
} from "./errors.ts";

const connectionLost = Object.assign(new Error("terminating connection"), {
  code: "57P01",
});

test.each([
  [
    new UserError("Event is not active.", "Start it first."),
    { kind: "user", message: "Event is not active. Start it first." },
  ],
  [
    new DiscordError("permission"),
    { kind: "permanent", discord: "permission" },
  ],
  [new DiscordError("cannot_dm"), { kind: "permanent", discord: "cannot_dm" }],
  [
    new DiscordError("unknown_member"),
    { kind: "permanent", discord: "unknown_member" },
  ],
  [new DiscordError("unavailable"), { kind: "transient" }],
  [
    new DiscordError("rate_limited", "slow", { retryAfterMs: 42_000 }),
    { kind: "rate_limited", retryAfterMs: 42_000 },
  ],
  [new Error("query failed", { cause: connectionLost }), { kind: "transient" }],
  [
    Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
    { kind: "transient" },
  ],
  [new RetryLater("summary claimed by A-7"), { kind: "transient" }],
  [new TypeError("x is undefined"), { kind: "bug" }],
])("classifies %s", (error, expected) => {
  expect(classify(error)).toEqual(expected);
});

test("transient errors back off 5 s, 30 s, 2 min, 10 min, then fail", () => {
  const delays: number[] = [];
  let attempts = 0;
  for (;;) {
    const next = retry({ kind: "transient" }, attempts, MAX_ATTEMPTS);
    attempts = next.attempts;
    if (next.status === "FAILED") break;
    delays.push(next.delayMs);
  }
  expect(delays).toEqual([5_000, 30_000, 120_000, 600_000]);
  expect(attempts).toBe(5);
  expect(retry({ kind: "bug" }, 4, MAX_ATTEMPTS)).toEqual({
    status: "FAILED",
    attempts: 5,
  });
});

test("a UserError fails at once and a rate limit reschedules without an attempt", () => {
  expect(
    retry(classify(new UserError("No.", "Try again.")), 0, MAX_ATTEMPTS),
  ).toEqual({
    status: "FAILED",
    attempts: 0,
  });
  const limited = new DiscordError("rate_limited", "slow", {
    retryAfterMs: 42_000,
  });
  expect(retry(classify(limited), 3, MAX_ATTEMPTS)).toEqual({
    status: "QUEUED",
    attempts: 3,
    delayMs: 42_000,
  });
  const now = new DiscordError("rate_limited", "now", { retryAfterMs: 0 });
  expect(retry(classify(now), 0, MAX_ATTEMPTS)).toEqual({
    status: "QUEUED",
    attempts: 0,
    delayMs: 1_000,
  });
  expect(retry(classify(limited), 3, MAX_ATTEMPTS, 61 * 60_000)).toEqual({
    status: "FAILED",
    attempts: 3,
  });
});

test("only a connection lost after sending may have committed", () => {
  const refused = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
  const dropped = new Error("query failed", {
    cause: new Error("Connection terminated unexpectedly"),
  });
  expect(mayHaveCommitted(refused)).toBe(false);
  expect(mayHaveCommitted(new Error("boom"))).toBe(false);
  expect(mayHaveCommitted(dropped)).toBe(true);
  expect(mayHaveCommitted(connectionLost)).toBe(true);
});

test("a refusal with a way forward says it after the reason", () => {
  expect(classify(new UserError("The event has ended.", NOTHING_MORE))).toEqual(
    {
      kind: "user",
      message: "The event has ended. Nothing more to do.",
    },
  );
});
