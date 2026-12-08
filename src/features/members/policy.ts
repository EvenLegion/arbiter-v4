import type { divisionKind } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import type { Requirement } from "../../discord/routes.ts";
import {
  buildNickname,
  stripLegacyRankSymbol,
  stripPrefixSegments,
  type PrefixDivision,
} from "../nicknames/policy.ts";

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
  if (requirement === "legionnaire") return granted.legionnaire;
  return true;
}

export function baseNicknameFor(
  member: Pick<Member, "nickname" | "globalName" | "username">,
): string {
  return member.nickname ?? member.globalName ?? member.username;
}

export function newBaseNickname(
  member: Pick<Member, "nickname" | "globalName" | "username">,
): string {
  const bare =
    member.nickname === null
      ? ""
      : stripPrefixSegments(stripLegacyRankSymbol(member.nickname));
  return bare.length > 0 ? bare : (member.globalName ?? member.username);
}

export type Reconciles = "nothing" | "badge" | "full";

export function reconcilesFor(
  divisions: readonly Pick<DivisionRole, "discordRoleId">[],
  change: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
  },
  badgeRoleIds: readonly string[] = [],
): Reconciles {
  const divisionRoles = new Set(divisions.map((d) => d.discordRoleId));
  const changed = [...change.added, ...change.removed];
  if (changed.length === 0) return "full";
  if (changed.some((roleId) => divisionRoles.has(roleId))) return "full";
  const badges = new Set(badgeRoleIds);
  return changed.some((roleId) => badges.has(roleId)) ? "badge" : "nothing";
}

export const INITIATE = "INT";

export function acceptedNickname(
  name: string,
  divisions: readonly (PrefixDivision & DivisionRole)[],
  roleIds: readonly string[],
): string {
  const held = new Set(roleIds);
  const after = divisions.filter(
    (d) =>
      d.code === INITIATE ||
      (d.discordRoleId !== null && held.has(d.discordRoleId)),
  );
  return buildNickname(name, after);
}
