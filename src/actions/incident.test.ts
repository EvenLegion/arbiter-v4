import { expect, test } from "vitest";
import { incidentFor, shouldPost } from "./incident.ts";
import type { Report } from "./report.ts";
import type { Steps } from "./steps.ts";

const row = (over: Partial<Parameters<typeof shouldPost>[0]["row"]> = {}) => ({
  id: 12,
  kind: "test.kind",
  source: "command" as const,
  actorDiscordUserId: "5",
  retries: 0,
  attempts: 1,
  maxAttempts: 5,
  ...over,
});

const dmClosed: Steps = {
  dm: { status: "failed", label: "DM", reason: "Closed.", kind: "cannot_dm" },
};

const roleFailed: Steps = {
  role: {
    status: "failed",
    label: "Role",
    reason: "No.",
    kind: "permission",
  },
};

const bulkWarned: Steps = {
  roles: {
    status: "done",
    label: "Roles",
    items: {
      total: 2,
      done: 1,
      warned: 1,
      failed: 0,
      skipped: 0,
      problems: [],
    },
  },
};

const post = (options: {
  status: "FAILED" | "PARTIAL" | "SUCCEEDED" | "CANCELLED";
  cause?: Report["cause"];
  needsAttention?: boolean;
  steps?: Steps;
  bulk?: boolean;
  via?: "reply" | "dm" | null;
  row?: ReturnType<typeof row>;
}) =>
  shouldPost({
    row: options.row ?? row(),
    status: options.status,
    report: {
      headline: "H.",
      lines: [],
      cause: options.cause,
      needsAttention: options.needsAttention,
    },
    steps: options.steps ?? {},
    bulk: options.bulk ?? false,
    via: options.via === undefined ? "reply" : options.via,
  });

test("a failure posts unless it is a refusal the caller was told", () => {
  expect(post({ status: "FAILED", cause: "permission" })).toBe(true);
  expect(post({ status: "FAILED", cause: "gave_up" })).toBe(true);
  expect(post({ status: "FAILED", cause: "user" })).toBe(false);
  expect(post({ status: "FAILED", cause: "user", via: null })).toBe(true);
  for (const via of ["reply", null] as const) {
    expect(post({ status: "FAILED", cause: "setup", via })).toBe(false);
  }
  expect(
    post({ status: "FAILED", cause: "setup", row: row({ retries: 1 }) }),
  ).toBe(false);
  expect(
    post({
      status: "FAILED",
      cause: "user",
      row: row({ source: "event", actorDiscordUserId: null }),
    }),
  ).toBe(true);
});

test("a partly done action posts unless only expected problems reached a told caller", () => {
  const partial = { status: "PARTIAL" as const, needsAttention: false };
  expect(post({ ...partial, steps: dmClosed })).toBe(false);
  expect(post({ ...partial, steps: dmClosed, via: null })).toBe(true);
  expect(post({ ...partial, steps: dmClosed, bulk: true })).toBe(true);
  expect(
    post({ status: "PARTIAL", needsAttention: true, steps: roleFailed }),
  ).toBe(true);
});

test("a bulk run with warned members and a retried action always post; a success does not", () => {
  expect(post({ status: "SUCCEEDED", bulk: true, steps: bulkWarned })).toBe(
    true,
  );
  expect(post({ status: "SUCCEEDED", row: row({ retries: 1 }) })).toBe(true);
  expect(post({ status: "SUCCEEDED" })).toBe(false);
  expect(post({ status: "CANCELLED", via: null })).toBe(true);
});

test("actions with no caller group by kind, step and reason", () => {
  const incident = (id: number) =>
    incidentFor({
      row: row({ id, source: "event", actorDiscordUserId: null }),
      status: "PARTIAL",
      report: { headline: "H.", lines: [], needsAttention: true },
      steps: roleFailed,
      bulk: false,
      via: null,
      content: "H.",
      attached: false,
      describe: () => "A member joining: <@7>",
    });
  expect(incident(1)?.key).toBe("test.kind:role:permission");
  expect(incident(2)?.key).toBe(incident(1)?.key);
  expect(incident(1)?.nonce).toBe("A-1:incident");
  expect(incident(1)?.triggeredBy).toBe("A member joining: <@7>");
  const told = incidentFor({
    row: row(),
    status: "FAILED",
    report: { headline: "H.", lines: [], cause: "bug" },
    steps: {},
    bulk: false,
    via: null,
    content: "H.",
    attached: false,
    describe: () => undefined,
  });
  expect(told?.key).toBe("action:A-12");
  expect(told?.attempts).toBe("2 of 5");
  const retried = incidentFor({
    row: row({ retries: 1 }),
    status: "SUCCEEDED",
    report: { headline: "Done.", lines: [] },
    steps: {},
    bulk: false,
    via: "dm",
    content: "Done.",
    attached: false,
    describe: () => undefined,
  });
  expect(retried?.key).toBe("action:A-12:1");
  expect(retried?.nonce).toBe("A-12:incident:1");
  expect(told?.todo).toBe(
    "The caller could not be told. Staff can restart it with `/staff actions retry action:12`, keeping what it finished.",
  );
});
