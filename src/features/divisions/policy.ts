import { choiceName } from "../../discord/message-parts.ts";
import {
  capabilities,
  CENTURION,
  type DivisionKind,
  type DivisionRole,
  OPTIO,
} from "../members/policy.ts";
import { TIERS, tierFor } from "../rank/policy.ts";

export interface BreakdownColumn {
  readonly label: string;
  readonly codes: readonly string[];
}

export interface BreakdownGroup {
  readonly name: string;
  readonly columns: readonly BreakdownColumn[];
}

const column = (...codes: string[]): BreakdownColumn => ({
  label: codes.join("/"),
  codes,
});

export const BREAKDOWN_GROUPS: readonly BreakdownGroup[] = [
  {
    name: "Legion / Reserve",
    columns: [column("LGN", "RES"), column("LGN"), column("RES")],
  },
  { name: "Command", columns: [column("CENT"), column("OPT")] },
  {
    name: "Divisions",
    columns: ["NVY", "NVY-L", "MRN", "MRN-L", "SUP", "SUP-L"].map((code) =>
      column(code),
    ),
  },
];

export const BREAKDOWN_COLUMNS: readonly BreakdownColumn[] =
  BREAKDOWN_GROUPS.flatMap((group) => group.columns);

export const BREAKDOWN_CODES: readonly string[] = [
  ...new Set(BREAKDOWN_COLUMNS.flatMap((c) => c.codes)),
];

export interface MemberDivisions {
  readonly total: number;
  readonly codes: readonly string[];
}

export type Breakdown = readonly (readonly number[])[];

export function divisionBreakdown(
  members: readonly MemberDivisions[],
): Breakdown {
  const counts = TIERS.map(() => BREAKDOWN_COLUMNS.map(() => 0));
  for (const member of members) {
    const row = counts[(tierFor(member.total)?.tier ?? 0) - 1];
    if (row === undefined) continue;
    BREAKDOWN_COLUMNS.forEach((c, index) => {
      if (c.codes.some((code) => member.codes.includes(code))) {
        row[index] = (row[index] ?? 0) + 1;
      }
    });
  }
  return counts;
}

export interface RoleDivision {
  readonly id: number;
  readonly discordRoleId: string | null;
}

export interface MemberRoles {
  readonly userId: string;
  readonly roleIds: readonly string[];
}

export interface Membership {
  readonly userId: string;
  readonly divisionId: number;
}

export interface MembershipPlan {
  readonly add: readonly Membership[];
  readonly remove: readonly (Membership & { readonly id: number })[];
}

export function planMemberships(
  divisions: readonly RoleDivision[],
  members: readonly MemberRoles[],
  current: readonly (Membership & { readonly id: number })[],
): MembershipPlan {
  const tracked = divisions.filter((d) => d.discordRoleId !== null);
  const trackedIds = new Set(tracked.map((d) => d.id));
  const byUser = Map.groupBy(current, (row) => row.userId);
  const add: Membership[] = [];
  const remove: (Membership & { id: number })[] = [];
  for (const { userId, roleIds } of members) {
    const held = new Set(roleIds);
    const wanted = new Set(
      tracked
        .filter((d) => d.discordRoleId !== null && held.has(d.discordRoleId))
        .map((d) => d.id),
    );
    const mine = byUser.get(userId) ?? [];
    const has = new Set(mine.map((row) => row.divisionId));
    for (const divisionId of wanted) {
      if (!has.has(divisionId)) add.push({ userId, divisionId });
    }
    for (const row of mine) {
      if (trackedIds.has(row.divisionId) && !wanted.has(row.divisionId)) {
        remove.push(row);
      }
    }
  }
  return { add, remove };
}

export function heldDivisionRoles(
  divisions: readonly RoleDivision[],
  roleIds: readonly string[],
): string[] {
  const held = new Set(roleIds);
  return divisions
    .flatMap((d) => (d.discordRoleId === null ? [] : [d.discordRoleId]))
    .filter((roleId) => held.has(roleId))
    .toSorted();
}

export const SELECTABLE_KINDS: readonly DivisionKind[] = [
  "NAVY",
  "MARINES",
  "SUPPORT",
];

export const LEAVE = "leave";

export interface NamedDivision extends DivisionRole {
  readonly name: string;
}

export function selectableDivisions<D extends DivisionRole>(
  divisions: readonly D[],
): (D & { readonly discordRoleId: string })[] {
  return divisions.filter(
    (d): d is D & { readonly discordRoleId: string } =>
      SELECTABLE_KINDS.includes(d.kind) && d.discordRoleId !== null,
  );
}

export interface RoleEdit {
  readonly edit: "add" | "remove";
  readonly roleId: string;
}

export type Selection =
  | { readonly kind: "refused" }
  | { readonly kind: "unknown" }
  | { readonly kind: "none" }
  | { readonly kind: "already"; readonly name: string }
  | {
      readonly kind: "joined" | "left";
      readonly name: string;
      readonly edits: readonly RoleEdit[];
    };

const removal = (d: { readonly discordRoleId: string }): RoleEdit => ({
  edit: "remove",
  roleId: d.discordRoleId,
});

export function planSelection(
  divisions: readonly NamedDivision[],
  roleIds: readonly string[],
  target: string,
): Selection {
  if (!capabilities(roleIds, divisions).legionnaire) return { kind: "refused" };
  const held = new Set(roleIds);
  const selectable = selectableDivisions(divisions);
  const mine = selectable.filter((d) => held.has(d.discordRoleId));
  if (target === LEAVE) {
    if (mine.length === 0) return { kind: "none" };
    const name = mine.map((d) => d.name).join(", ");
    return { kind: "left", name, edits: mine.map(removal) };
  }
  const chosen = selectable.find((d) => d.code === target);
  if (chosen === undefined) return { kind: "unknown" };
  const others = mine.filter((d) => d.code !== chosen.code);
  const holds = held.has(chosen.discordRoleId);
  if (holds && others.length === 0) {
    return { kind: "already", name: chosen.name };
  }
  const add: RoleEdit[] = holds
    ? []
    : [{ edit: "add", roleId: chosen.discordRoleId }];
  return {
    kind: "joined",
    name: chosen.name,
    edits: [...add, ...others.map(removal)],
  };
}

const normal = (value: string) => value.trim().toLowerCase();

const privileged = (d: DivisionRole) =>
  d.kind === "STAFF" || d.code === CENTURION || d.code === OPTIO;

export function grantsCapability<D extends DivisionRole>(
  division: D,
  divisions: readonly D[],
): boolean {
  if (privileged(division)) return true;
  const roleId = division.discordRoleId;
  return (
    roleId !== null &&
    divisions.some((d) => privileged(d) && d.discordRoleId === roleId)
  );
}

export function capabilityRoleIds(
  divisions: readonly DivisionRole[],
): Set<string> {
  return new Set(
    divisions.flatMap((d) =>
      d.discordRoleId !== null && grantsCapability(d, divisions)
        ? [d.discordRoleId]
        : [],
    ),
  );
}

export function findDivision<D extends NamedDivision>(
  divisions: readonly D[],
  value: string,
): D | undefined {
  const wanted = normal(value);
  if (wanted.length === 0) return undefined;
  return (
    divisions.find((d) => d.code.toLowerCase() === wanted) ??
    divisions.find((d) => d.name.toLowerCase() === wanted) ??
    divisions.find((d) => `${d.name} (${d.code})`.toLowerCase() === wanted)
  );
}

export function divisionChoices(
  divisions: readonly NamedDivision[],
  query: string,
): { name: string; value: string }[] {
  const q = normal(query);
  const starts = (d: NamedDivision) => [
    d.name.toLowerCase().startsWith(q) ? 0 : 1,
    d.code.toLowerCase().startsWith(q) ? 0 : 1,
  ];
  return divisions
    .filter(
      (d) =>
        q.length === 0 ||
        d.name.toLowerCase().includes(q) ||
        d.code.toLowerCase().includes(q),
    )
    .toSorted((a, b) => {
      const [an = 0, ac = 0] = starts(a);
      const [bn = 0, bc = 0] = starts(b);
      return (
        an - bn ||
        ac - bc ||
        a.name.localeCompare(b.name) ||
        a.code.localeCompare(b.code)
      );
    })
    .slice(0, 25)
    .map((d) => ({
      name: choiceName(`${d.name} (${d.code})`),
      value: d.code,
    }));
}
