import { describe, expect, test } from "vitest";
import {
  checkSingle,
  didNotAttend,
  medalRecipients,
  notInServer,
  notStandalone,
  type SingleTarget,
} from "./policy.ts";

const MEDAL = "100000000000000900";
const A = "100000000000000001";
const B = "100000000000000002";
const C = "100000000000000003";
const D = "100000000000000004";

const refused = (refusal: string) => ({ kind: "refused", refusal });

test("the recipients are members with a MERIT decision who lack the role", () => {
  const members = [
    { userId: A, roleIds: [] },
    { userId: B, roleIds: [MEDAL] },
    { userId: D, roleIds: ["other"] },
  ];
  expect(medalRecipients([D, A, B, C, A], members, MEDAL)).toEqual({
    give: [A, D],
    has: 1,
    absent: 1,
  });
});

describe("v3's eligibility rules for one member", () => {
  const base: SingleTarget = {
    memberId: A,
    roleId: MEDAL,
    roleName: "Medal: Test",
    event: null,
    attended: false,
    standalone: true,
    member: { roleIds: [] },
  };
  const ended = { name: "Op", state: "FINALIZED_NO_MERITS" } as const;
  const active = { name: "Op", state: "ACTIVE" } as const;

  test.each([
    ["without an event, a member of INT, LGN or RES", {}, { kind: "give" }],
    [
      "without an event, anyone else is refused",
      { standalone: false },
      refused(notStandalone(A)),
    ],
    [
      "with an event, an attendee in any state",
      { event: ended, attended: true, standalone: false },
      { kind: "give" },
    ],
    [
      "with an ended event, a non-attendee is refused even in LGN",
      { event: ended },
      refused(didNotAttend(A, "Op")),
    ],
    [
      "with an active event, a non-attendee in INT, LGN or RES",
      { event: active },
      { kind: "give" },
    ],
    [
      "with an active event, anyone else is refused",
      { event: active, standalone: false },
      refused(didNotAttend(A, "Op")),
    ],
    [
      "a member who left is refused",
      { member: null },
      refused(notInServer(A, "Medal: Test")),
    ],
    [
      "a member who has the role already",
      { member: { roleIds: [MEDAL] } },
      { kind: "has" },
    ],
  ] as const)("%s", (_name, overrides, expected) => {
    expect(checkSingle({ ...base, ...overrides })).toEqual(expected);
  });
});
