import { expect, test } from "vitest";
import { NicknameTooLong } from "../nicknames/policy.ts";
import {
  acceptedNickname,
  allows,
  capabilities,
  newBaseNickname,
  reconcilesFor,
  type DivisionRole,
} from "./policy.ts";

const divisions: DivisionRole[] = [
  { code: "SEC", kind: "STAFF", discordRoleId: "900000000000000001" },
  { code: "CENT", kind: "SPECIAL", discordRoleId: "900000000000000002" },
  { code: "OPT", kind: "SPECIAL", discordRoleId: "900000000000000003" },
  { code: "LGN", kind: "LEGIONNAIRE", discordRoleId: "900000000000000004" },
  { code: "AFK", kind: "SPECIAL", discordRoleId: null },
];

const none = {
  staff: false,
  eventOperator: false,
  centurion: false,
  optio: false,
  legionnaire: false,
};

test.each([
  {
    holds: "a staff division role",
    roleIds: ["900000000000000001"],
    expected: { ...none, staff: true, eventOperator: true },
  },
  {
    holds: "CENT",
    roleIds: ["900000000000000002"],
    expected: { ...none, centurion: true, eventOperator: true },
  },
  {
    holds: "OPT",
    roleIds: ["900000000000000003"],
    expected: { ...none, optio: true, eventOperator: true },
  },
  {
    holds: "the Legionnaire role",
    roleIds: ["900000000000000004"],
    expected: { ...none, legionnaire: true },
  },
  {
    holds: "no division role",
    roleIds: ["900000000000000099"],
    expected: none,
  },
])("a member holding $holds", ({ roleIds, expected }) => {
  expect(capabilities(roleIds, divisions)).toEqual(expected);
});

test.each([
  { requirement: "member", granted: none, allowed: true },
  { requirement: "legionnaire", granted: none, allowed: false },
  {
    requirement: "legionnaire",
    granted: { ...none, legionnaire: true },
    allowed: true,
  },
  {
    requirement: "legionnaire",
    granted: { ...none, staff: true },
    allowed: false,
  },
  { requirement: "staff", granted: none, allowed: false },
  {
    requirement: "staff",
    granted: { ...none, eventOperator: true },
    allowed: false,
  },
  { requirement: "staff", granted: { ...none, staff: true }, allowed: true },
  { requirement: "eventOperator", granted: none, allowed: false },
  {
    requirement: "eventOperator",
    granted: { ...none, legionnaire: true },
    allowed: false,
  },
  {
    requirement: "eventOperator",
    granted: { ...none, eventOperator: true },
    allowed: true,
  },
] as const)(
  "$requirement with $granted is allowed: $allowed",
  ({ requirement, granted, allowed }) => {
    expect(allows(granted, requirement)).toBe(allowed);
  },
);

const BADGE_ROLES = ["ferrum-1", "ferrum-2", "divider"];

const roleDivisions = [
  { discordRoleId: "navy" },
  { discordRoleId: "marines" },
  { discordRoleId: null },
];

test.each([
  { added: ["ferrum-2"], removed: ["ferrum-1"], needs: "badge" },
  { added: ["divider", "colour"], removed: [], needs: "badge" },
  { added: ["colour"], removed: ["level-5"], needs: "nothing" },
  { added: ["ferrum-1", "navy"], removed: [], needs: "full" },
  { added: [], removed: ["marines"], needs: "full" },
  { added: [], removed: [], needs: "full" },
])(
  "a change adding $added and removing $removed needs a $needs reconcile",
  ({ added, removed, needs }) => {
    expect(reconcilesFor(roleDivisions, { added, removed }, BADGE_ROLES)).toBe(
      needs,
    );
  },
);

const accepting = [
  {
    id: 1,
    code: "INT",
    kind: "INITIATE",
    displayNamePrefix: "INT",
    discordRoleId: "900000000000000001",
  },
  {
    id: 2,
    code: "LGN",
    kind: "LEGIONNAIRE",
    displayNamePrefix: "LGN",
    discordRoleId: "900000000000000002",
  },
] as const;

test("the accepted nickname carries the Initiate prefix", () => {
  expect(acceptedNickname("Callsign", accepting, [])).toBe("INT | Callsign");
});

test("a name whose accepted nickname is over 32 characters is refused", () => {
  expect(() => acceptedNickname("A".repeat(27), accepting, [])).toThrow(
    NicknameTooLong,
  );
  expect(acceptedNickname("A".repeat(27), [], [])).toBe("A".repeat(27));
});

test.each([
  [{ nickname: "LGN | Pilot ①", globalName: "G", username: "u" }, "Pilot"],
  [{ nickname: "NVY | AIR | Pilot", globalName: null, username: "u" }, "Pilot"],
  [{ nickname: "LGN |", globalName: "Global", username: "u" }, "Global"],
  [{ nickname: null, globalName: null, username: "user" }, "user"],
])("newBaseNickname(%j) is %j", (member, expected) => {
  expect(newBaseNickname(member)).toBe(expected);
});
