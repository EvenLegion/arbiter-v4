import type { Role } from "../../discord/port.ts";
import { TIERS, tierFor, type Tier } from "../rank/policy.ts";

export interface BadgeRoles {
  readonly roleIds: ReadonlyMap<number, string>;
  readonly dividerRoleId: string | null;
}

export interface BadgeChange {
  readonly earned: Tier | null;
  readonly applied: Tier | null;
  readonly add: string | null;
  readonly remove: readonly string[];
  readonly addDivider: string | null;
  readonly removeDivider: string | null;
}

export type BadgePlan =
  | { readonly kind: "off" }
  | ({ readonly kind: "unchanged" } & BadgeChange)
  | ({ readonly kind: "change" } & BadgeChange);

function appliedTier(roles: BadgeRoles, earned: Tier | null) {
  if (earned === null) return null;
  return (
    TIERS.slice(0, earned.tier)
      .toReversed()
      .find((tier) => roles.roleIds.has(tier.tier)) ?? null
  );
}

export function planBadge(
  roles: BadgeRoles,
  total: number,
  heldRoleIds: readonly string[],
): BadgePlan {
  if (roles.roleIds.size === 0) return { kind: "off" };
  const held = new Set(heldRoleIds);
  const earned = tierFor(total);
  const applied = appliedTier(roles, earned);
  const target =
    applied === null ? null : (roles.roleIds.get(applied.tier) ?? null);
  const remove = TIERS.flatMap((tier) => {
    const roleId = roles.roleIds.get(tier.tier);
    return roleId !== undefined && roleId !== target && held.has(roleId)
      ? [roleId]
      : [];
  });
  const divider = roles.dividerRoleId;
  const holdsDivider = divider !== null && held.has(divider);
  const change: BadgeChange = {
    earned,
    applied,
    add: target !== null && !held.has(target) ? target : null,
    remove,
    addDivider: target !== null && !holdsDivider ? divider : null,
    removeDivider: target === null && holdsDivider ? divider : null,
  };
  const unchanged =
    change.add === null &&
    remove.length === 0 &&
    change.addDivider === null &&
    change.removeDivider === null;
  return { kind: unchanged ? "unchanged" : "change", ...change };
}

export interface BadgeRoleIssue {
  readonly label: string;
  readonly roleId: string;
  readonly problem: "missing" | "unmanageable";
}

export function checkBadgeRoles(
  roles: BadgeRoles,
  guildRoles: readonly Role[],
): BadgeRoleIssue[] {
  if (roles.roleIds.size === 0) return [];
  const byId = new Map(guildRoles.map((role) => [role.id, role]));
  const configured = [
    ...TIERS.flatMap((tier) => {
      const roleId = roles.roleIds.get(tier.tier);
      return roleId === undefined ? [] : [{ label: tier.label, roleId }];
    }),
    ...(roles.dividerRoleId === null
      ? []
      : [{ label: "Divider", roleId: roles.dividerRoleId }]),
  ];
  return configured.flatMap(({ label, roleId }): BadgeRoleIssue[] => {
    const role = byId.get(roleId);
    if (role === undefined) return [{ label, roleId, problem: "missing" }];
    if (!role.manageable) return [{ label, roleId, problem: "unmanageable" }];
    return [];
  });
}
