import type { Refusal } from "../../actions/errors.ts";
import { describe, expect, test } from "vitest";
import {
  cannotManage,
  checkSingle,
  confirmedRecipients,
  didNotAttend,
  eventMedalRefusal,
  MEDAL_REFUSALS,
  medalRole,
  managedRole,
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

const refused = (refusal: Refusal) => ({ kind: "refused", refusal });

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

describe("the medal role", () => {
  const role = (name: string, manageable = true, managed = false) => ({
    id: MEDAL,
    name,
    position: 1,
    manageable,
    managed,
  });

  test.each([
    [
      "a Medal: role the bot can manage",
      [role("Medal: Test")],
      { ok: true, id: MEDAL, name: "Medal: Test" },
    ],
    [
      "a role without the prefix",
      [role("Veteran")],
      { ok: false, refusal: MEDAL_REFUSALS.role },
    ],
    ["a missing role", [], { ok: false, refusal: MEDAL_REFUSALS.role }],
    [
      "a Medal: role above the bot's",
      [role("Medal: Test", false)],
      { ok: false, refusal: cannotManage("Medal: Test") },
    ],
    [
      "a Medal: role an integration manages",
      [role("Medal: Test", false, true)],
      { ok: false, refusal: managedRole("Medal: Test") },
    ],
  ] as const)("%s", (_name, roles, expected) => {
    expect(medalRole(roles, MEDAL)).toEqual(expected);
  });
});

test.each([
  ["FINALIZED_WITH_MERITS", null],
  ["FINALIZED_NO_MERITS", MEDAL_REFUSALS.noMerits],
  ["ENDED_PENDING_REVIEW", MEDAL_REFUSALS.notFinalized],
  ["ACTIVE", MEDAL_REFUSALS.notFinalized],
] as const)("an event medal run on a %s event", (state, expected) => {
  expect(eventMedalRefusal(state)).toBe(expected);
});

test("medal DMs go only to batches whose role was confirmed, and to none once confirmation stopped early", () => {
  const batches = [
    { key: "1", userIds: [A, B] },
    { key: "2", userIds: [C] },
    { key: "3", userIds: [D] },
  ];
  const failed = { key: "2" };
  expect(
    confirmedRecipients(batches, { skipped: 0, problems: [failed] }),
  ).toEqual([A, B, D]);
  expect(
    confirmedRecipients(batches, { skipped: 1, problems: [failed] }),
  ).toEqual([]);
});
