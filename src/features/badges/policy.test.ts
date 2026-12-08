import { expect, test } from "vitest";
import { checkBadgeRoles, planBadge, type BadgeRoles } from "./policy.ts";

const roles: BadgeRoles = {
  roleIds: new Map([
    [1, "ferrum-1"],
    [4, "aes-1"],
    [6, "aes-3"],
  ]),
  dividerRoleId: "divider",
};

test("with no badge role configured, badge roles are off", () => {
  const off = { roleIds: new Map(), dividerRoleId: "divider" };
  expect(planBadge(off, 50, ["ferrum-1", "divider"])).toEqual({ kind: "off" });
});

test.each([
  {
    case: "a tier without a role falls back to the highest configured one below",
    total: 5,
    held: [],
    expected: { add: "aes-1", remove: [], addDivider: "divider" },
  },
  {
    case: "a demotion swaps the badge down and keeps the divider",
    total: 2,
    held: ["aes-3", "divider"],
    expected: { add: "ferrum-1", remove: ["aes-3"], addDivider: null },
  },
  {
    case: "dropping below every floor removes the badge and the divider",
    total: 0,
    held: ["aes-1", "divider", "other"],
    expected: { add: null, remove: ["aes-1"], removeDivider: "divider" },
  },
  {
    case: "a hand-removed badge is put back",
    total: 6,
    held: ["divider"],
    expected: { add: "aes-3", remove: [], addDivider: null },
  },
  {
    case: "every stale badge role is removed, in ladder order",
    total: 10,
    held: ["aes-1", "aes-3", "ferrum-1", "divider"],
    expected: { add: null, remove: ["ferrum-1", "aes-1"] },
  },
])("$case", ({ total, held, expected }) => {
  expect(planBadge(roles, total, held)).toMatchObject({
    kind: "change",
    ...expected,
  });
});

test("a member who holds the right badge and the divider needs no change", () => {
  expect(planBadge(roles, 7, ["aes-3", "divider", "other"])).toMatchObject({
    kind: "unchanged",
    add: null,
    remove: [],
    addDivider: null,
    removeDivider: null,
  });
});

const guildRole = (id: string, manageable = true) => ({
  id,
  name: id,
  position: 1,
  manageable,
  managed: false,
});

test("the role check reports missing and unmanageable roles, divider included", () => {
  const guild = [guildRole("ferrum-1"), guildRole("aes-1", false)];
  expect(checkBadgeRoles(roles, guild)).toEqual([
    { label: "Aes I", roleId: "aes-1", problem: "unmanageable" },
    { label: "Aes III", roleId: "aes-3", problem: "missing" },
    { label: "Divider", roleId: "divider", problem: "missing" },
  ]);
  const all = [...guild, guildRole("aes-3"), guildRole("divider")];
  expect(
    checkBadgeRoles(
      roles,
      all.map((r) => ({ ...r, manageable: true })),
    ),
  ).toEqual([]);
  expect(
    checkBadgeRoles({ roleIds: new Map(), dividerRoleId: "divider" }, []),
  ).toEqual([]);
});
