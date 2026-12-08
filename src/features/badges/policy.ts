import type { Member, Role } from "../../discord/port.ts";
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
  readonly problem: "missing" | "unmanageable" | "division";
}

export function configuredBadgeRoles(roles: BadgeRoles) {
  return [
    ...TIERS.flatMap((tier) => {
      const roleId = roles.roleIds.get(tier.tier);
      return roleId === undefined ? [] : [{ label: tier.label, roleId }];
    }),
    ...(roles.dividerRoleId === null
      ? []
      : [{ label: "Divider", roleId: roles.dividerRoleId }]),
  ];
}

export function divisionCollisions(
  roles: BadgeRoles,
  divisionRoleIds: readonly (string | null)[],
): BadgeRoleIssue[] {
  const taken = new Set(divisionRoleIds);
  return configuredBadgeRoles(roles)
    .filter(({ roleId }) => taken.has(roleId))
    .map(({ label, roleId }) => ({ label, roleId, problem: "division" }));
}

export function checkBadgeRoles(
  roles: BadgeRoles,
  guildRoles: readonly Role[],
  divisionRoleIds: readonly (string | null)[] = [],
): BadgeRoleIssue[] {
  if (roles.roleIds.size === 0) return [];
  const byId = new Map(guildRoles.map((role) => [role.id, role]));
  const taken = new Set(divisionRoleIds);
  return configuredBadgeRoles(roles).flatMap(
    ({ label, roleId }): BadgeRoleIssue[] => {
      if (taken.has(roleId)) return [{ label, roleId, problem: "division" }];
      const role = byId.get(roleId);
      if (role === undefined) return [{ label, roleId, problem: "missing" }];
      if (!role.manageable) return [{ label, roleId, problem: "unmanageable" }];
      return [];
    },
  );
}

export type PlannedAction = "add" | "swap" | "remove" | "none" | "unconfigured";

export const PLANNED_ACTIONS: readonly PlannedAction[] = [
  "add",
  "swap",
  "remove",
  "none",
  "unconfigured",
];

export type DividerAction = "add" | "remove" | "none";

export interface MemberPlan {
  readonly userId: string;
  readonly username: string;
  readonly total: number;
  readonly earned: Tier | null;
  readonly roleConfigured: boolean;
  readonly held: readonly Tier[];
  readonly action: PlannedAction;
  readonly divider: DividerAction;
  readonly change: boolean;
  readonly badgeRoleIds: readonly string[];
}

export interface BadgesPlan {
  readonly members: readonly MemberPlan[];
  readonly replaced: number;
}

function plannedAction(plan: BadgePlan, unconfigured: boolean): PlannedAction {
  if (plan.kind !== "off" && plan.add !== null) {
    return plan.remove.length > 0 ? "swap" : "add";
  }
  if (plan.kind !== "off" && plan.remove.length > 0) return "remove";
  return unconfigured ? "unconfigured" : "none";
}

function dividerAction(plan: BadgePlan): DividerAction {
  if (plan.kind === "off") return "none";
  if (plan.addDivider !== null) return "add";
  return plan.removeDivider === null ? "none" : "remove";
}

const bySnowflake = (a: Member, b: Member) =>
  a.userId.length - b.userId.length ||
  (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0);

export function countedTotals(
  totals: ReadonlyMap<string, number>,
  replaced: ReadonlySet<string>,
): Map<string, number> {
  const counted = new Map(totals);
  for (const userId of replaced) counted.set(userId, 0);
  return counted;
}

export function planBadges(
  roles: BadgeRoles,
  members: readonly Member[],
  totals: ReadonlyMap<string, number>,
  replaced: ReadonlySet<string>,
): BadgesPlan {
  const humans = members.filter((member) => !member.isBot);
  const tierOf = new Map(
    [...roles.roleIds].map(([tier, roleId]) => [roleId, tier]),
  );
  const badgeRole = (roleId: string) =>
    tierOf.has(roleId) || roleId === roles.dividerRoleId;
  const counted = countedTotals(totals, replaced);
  const planned = humans.toSorted(bySnowflake).map((member): MemberPlan => {
    const total = counted.get(member.userId) ?? 0;
    const plan = planBadge(roles, total, member.roleIds);
    const earned = tierFor(total);
    const roleConfigured = earned !== null && roles.roleIds.has(earned.tier);
    const held = TIERS.filter((tier) => {
      const roleId = roles.roleIds.get(tier.tier);
      return roleId !== undefined && member.roleIds.includes(roleId);
    });
    return {
      userId: member.userId,
      username: member.username,
      total,
      earned,
      roleConfigured,
      held,
      action: plannedAction(plan, earned !== null && !roleConfigured),
      divider: dividerAction(plan),
      change: plan.kind === "change",
      badgeRoleIds: member.roleIds.filter(badgeRole),
    };
  });
  const merged = humans.filter((member) => replaced.has(member.userId));
  return { members: planned, replaced: merged.length };
}
