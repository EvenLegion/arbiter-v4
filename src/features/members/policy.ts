import type { divisionKind } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import type { Requirement } from "../../discord/routes.ts";
import type { BadgeRoles } from "../badges/policy.ts";

export type DivisionKind = (typeof divisionKind.enumValues)[number];

export interface DivisionRole {
  readonly code: string;
  readonly kind: DivisionKind;
  readonly discordRoleId: string | null;
}

export interface Capabilities {
  readonly staff: boolean;
  readonly eventOperator: boolean;
  readonly centurion: boolean;
  readonly optio: boolean;
  readonly legionnaire: boolean;
}

export const CENTURION = "CENT";
export const OPTIO = "OPT";

export function capabilities(
  roleIds: readonly string[],
  divisions: readonly DivisionRole[],
): Capabilities {
  const held = new Set(roleIds);
  const holds = (division: DivisionRole) =>
    division.discordRoleId !== null && held.has(division.discordRoleId);
  const mine = divisions.filter(holds);
  const staff = mine.some((d) => d.kind === "STAFF");
  const centurion = mine.some((d) => d.code === CENTURION);
  const optio = mine.some((d) => d.code === OPTIO);
  return {
    staff,
    eventOperator: staff || centurion || optio,
    centurion,
    optio,
    legionnaire: mine.some((d) => d.kind === "LEGIONNAIRE"),
  };
}

export function allows(
  granted: Capabilities,
  requirement: Requirement,
): boolean {
  if (requirement === "staff") return granted.staff;
  if (requirement === "eventOperator") return granted.eventOperator;
  return true;
}

export function baseNicknameFor(
  member: Pick<Member, "nickname" | "globalName" | "username">,
): string {
  return member.nickname ?? member.globalName ?? member.username;
}

export type Reconciles = "badge" | "full";

export function reconcilesFor(
  badges: BadgeRoles,
  change: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  },
): Reconciles {
  const badgeRoles = new Set(badges.roleIds.values());
  if (badges.dividerRoleId !== null) badgeRoles.add(badges.dividerRoleId);
  const changed = [...change.added, ...change.removed];
  const badgeOnly =
    changed.length > 0 && changed.every((roleId) => badgeRoles.has(roleId));
  return badgeOnly ? "badge" : "full";
}
