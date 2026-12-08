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
