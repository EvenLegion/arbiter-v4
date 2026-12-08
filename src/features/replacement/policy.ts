import type { Role } from "../../discord/port.ts";
import type { BadgeRoles } from "../badges/policy.ts";
import type { Blocker } from "./store.ts";

const USER_ID = /^(?:<@!?(\d{17,20})>|(\d{17,20}))$/;

export function parseUserId(raw: string): string | undefined {
  const match = USER_ID.exec(raw.trim());
  return match?.[1] ?? match?.[2];
}

export interface RoleCopy {
  readonly copy: readonly Role[];
  readonly aboveBot: readonly Role[];
}

export function rolesToCopy(options: {
  readonly oldRoleIds: readonly string[];
  readonly newRoleIds: readonly string[];
  readonly roles: readonly Role[];
  readonly badges: BadgeRoles;
  readonly guildId: string;
}): RoleCopy {
  const { oldRoleIds, badges } = options;
  const held = new Set(options.newRoleIds);
  const skipped = new Set([
    options.guildId,
    ...badges.roleIds.values(),
    ...(badges.dividerRoleId === null ? [] : [badges.dividerRoleId]),
  ]);
  const byId = new Map(options.roles.map((role) => [role.id, role]));
  const copy = [...new Set(oldRoleIds)].flatMap((id) => {
    const role = byId.get(id);
    if (role === undefined || role.managed) return [];
    return held.has(id) || skipped.has(id) ? [] : [role];
  });
  return {
    copy,
    aboveBot: copy.filter((role) => !role.manageable),
  };
}

export function previewBlockers(
  blockers: readonly Blocker[],
  newMemberPresent: boolean,
): Blocker[] {
  return blockers.filter(
    (blocker) => !(blocker.kind === "new_missing" && newMemberPresent),
  );
}
