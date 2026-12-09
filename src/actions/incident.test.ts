import { expect, test } from "vitest";
import { incidentFor } from "./incident.ts";
import type { Steps } from "./steps.ts";

const row = (over: Partial<Parameters<typeof incidentFor>[0]["row"]> = {}) => ({
  id: 12,
  kind: "test.kind",
  source: "command" as const,
  actorDiscordUserId: "5",
  retries: 0,
  attempts: 1,
  maxAttempts: 5,
  ...over,
});

const roleFailed: Steps = {
  role: {
    status: "failed",
    label: "Role",
    reason: "No.",
    kind: "permission",
  },
};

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
