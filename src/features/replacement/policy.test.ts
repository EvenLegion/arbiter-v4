import { expect, test } from "vitest";
import type { Role } from "../../discord/port.ts";
import { parseUserId, previewBlockers, rolesToCopy } from "./policy.ts";

const role = (id: string, change: Partial<Role> = {}): Role => ({
  id,
  name: id,
  position: 1,
  manageable: true,
  managed: false,
  ...change,
});

const roles = [
  role("guild"),
  role("division"),
  role("cosmetic"),
  role("medal"),
  role("booster", { managed: true }),
  role("aes-1"),
  role("divider"),
  role("admin", { manageable: false }),
];

const base = {
  roles,
  badges: { roleIds: new Map([[4, "aes-1"]]), dividerRoleId: "divider" },
  guildId: "guild",
};

const ids = (list: readonly Role[]) => list.map((r) => r.id);

test("copies the old account's roles except @everyone, managed, badge and divider roles", () => {
  const plan = rolesToCopy({
    ...base,
    oldRoleIds: [
      "guild",
      "division",
      "cosmetic",
      "booster",
      "aes-1",
      "divider",
      "admin",
      "deleted",
    ],
    newRoleIds: [],
  });
  expect(ids(plan.copy)).toEqual(["division", "cosmetic", "admin"]);
  expect(ids(plan.aboveBot)).toEqual(["admin"]);
});

test("a rerun copies only the roles an earlier run did not", () => {
  const plan = rolesToCopy({
    ...base,
    oldRoleIds: ["division", "cosmetic", "medal"],
    newRoleIds: ["division", "cosmetic", "aes-1"],
  });
  expect(ids(plan.copy)).toEqual(["medal"]);
});

test("a new account with no user row blocks only when it is not in the server, since Confirm registers it", () => {
  const blockers = [{ kind: "new_missing" } as const];
  expect(previewBlockers(blockers, true)).toEqual([]);
  expect(previewBlockers(blockers, false)).toEqual(blockers);
});

test("old_id takes an ID or a whole mention, and refuses a half-written mention", () => {
  const id = "123456789012345678";
  expect([id, `<@${id}>`, `<@!${id}>`, ` ${id} `].map(parseUserId)).toEqual([
    id,
    id,
    id,
    id,
  ]);
  expect([`<@${id}`, `${id}>`, `<@!${id}`, `@${id}`].map(parseUserId)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
});
