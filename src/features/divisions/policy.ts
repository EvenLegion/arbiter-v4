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
