import { expect, test } from "vitest";
import {
  CAUSES,
  causeWords,
  endedBy,
  errorChannelHears,
  needsAttention,
  refused,
  retryCanFix,
  type Cause,
} from "./outcome.ts";
import type { Steps } from "./steps.ts";

const RULES: Record<
  Cause,
  {
    refusal: boolean;
    retryable: boolean;
    attention: boolean;
    postedWhenTold: boolean;
    postedUntold: boolean;
  }
> = {
  user: {
    refusal: true,
    retryable: false,
    attention: false,
    postedWhenTold: false,
    postedUntold: true,
  },
  gave_up: {
    refusal: false,
    retryable: false,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  setup: {
    refusal: true,
    retryable: false,
    attention: false,
    postedWhenTold: false,
    postedUntold: false,
  },
  permission: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  discord: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  temporary: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  rate_limited: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  bug: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  interrupted: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
  cancelled: {
    refusal: false,
    retryable: true,
    attention: true,
    postedWhenTold: true,
    postedUntold: true,
  },
};

const caller = {
  source: "command" as const,
  actorDiscordUserId: "5",
  retries: 0,
};

const hears = (options: {
  status: "FAILED" | "PARTIAL" | "SUCCEEDED" | "CANCELLED";
  cause?: Cause;
  needsAttention?: boolean;
  steps?: Steps;
  bulk?: boolean;
  via?: "reply" | null;
  row?: Partial<typeof caller> | { source: "event"; actorDiscordUserId: null };
}) =>
  errorChannelHears({
    row: { ...caller, ...options.row },
    status: options.status,
    report: { cause: options.cause, needsAttention: options.needsAttention },
    steps: options.steps ?? {},
    bulk: options.bulk ?? false,
    via: options.via === undefined ? "reply" : options.via,
  });

test("each cause of a failed action has one set of rules", () => {
  for (const cause of CAUSES) {
    const failed = { status: "FAILED" as const, cause };
    expect({
      cause,
      refusal: refused(failed),
      retryable: retryCanFix(failed),
      attention: needsAttention("FAILED", cause, {}),
      postedWhenTold: hears(failed),
      postedUntold: hears({ ...failed, via: null }),
    }).toEqual({ cause, ...RULES[cause] });
    expect(causeWords(cause)).not.toBe("");
    expect(endedBy(cause)).not.toBe("");
  }
  expect(retryCanFix({ status: "FAILED" })).toBe(false);
  expect(needsAttention("FAILED", undefined, {})).toBe(true);
  expect(refused({ status: "PARTIAL", cause: "user" })).toBe(false);
  expect(retryCanFix({ status: "PARTIAL", cause: "bug" })).toBe(false);
  expect(hears({ status: "FAILED", cause: "setup", row: { retries: 1 } })).toBe(
    false,
  );
  expect(
    hears({
      status: "FAILED",
      cause: "user",
      row: { source: "event", actorDiscordUserId: null },
    }),
  ).toBe(true);
});

const refusedStep = (kind?: string): Steps => ({
  dm: { status: "failed", label: "DM", reason: "No.", kind },
});

const items = (warned: number, failed: number) => ({
  total: 2,
  done: 2 - warned - failed,
  failed,
  warned,
  skipped: 0,
  problems: [],
});

test("a partly done action needs attention unless every problem is expected", () => {
  expect(needsAttention("SUCCEEDED", undefined, {})).toBe(false);
  expect(needsAttention("CANCELLED", "cancelled", {})).toBe(false);
  expect(needsAttention("PARTIAL", undefined, refusedStep("cannot_dm"))).toBe(
    false,
  );
  expect(
    needsAttention("PARTIAL", undefined, refusedStep("unknown_member")),
  ).toBe(false);
  expect(needsAttention("PARTIAL", undefined, refusedStep("permission"))).toBe(
    true,
  );
  expect(needsAttention("PARTIAL", undefined, refusedStep())).toBe(true);
  expect(
    needsAttention("PARTIAL", undefined, {
      x: { status: "unknown", label: "X" },
    }),
  ).toBe(true);
  expect(
    needsAttention("PARTIAL", undefined, {
      x: { status: "done", label: "X", items: items(0, 1) },
    }),
  ).toBe(true);
});

test("the error channel hears a partly done, bulk, retried or untold action", () => {
  const partial = { status: "PARTIAL" as const, needsAttention: false };
  const dmClosed = refusedStep("cannot_dm");
  expect(hears({ ...partial, steps: dmClosed })).toBe(false);
  expect(hears({ ...partial, steps: dmClosed, via: null })).toBe(true);
  expect(hears({ ...partial, steps: dmClosed, bulk: true })).toBe(true);
  expect(
    hears({
      status: "PARTIAL",
      needsAttention: true,
      steps: refusedStep("permission"),
    }),
  ).toBe(true);
  const warned: Steps = {
    roles: { status: "done", label: "Roles", items: items(1, 0) },
  };
  expect(hears({ status: "SUCCEEDED", bulk: true, steps: warned })).toBe(true);
  expect(hears({ status: "SUCCEEDED", row: { retries: 1 } })).toBe(true);
  expect(hears({ status: "SUCCEEDED" })).toBe(false);
  expect(hears({ status: "CANCELLED", via: null })).toBe(true);
});
