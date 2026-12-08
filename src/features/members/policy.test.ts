import { expect, test } from "vitest";
import { allows, capabilities, type DivisionRole } from "./policy.ts";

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
