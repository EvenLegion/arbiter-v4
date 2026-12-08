import { describe, expect, test } from "vitest";
import { BREAKDOWN_COLUMNS, divisionBreakdown } from "./policy.ts";

const counts = (total: number, codes: string[]) => {
  const breakdown = divisionBreakdown([{ total, codes }]);
  const rows = breakdown.flatMap((row, index) =>
    row.some((n) => n > 0) ? [index + 1] : [],
  );
  const labels = BREAKDOWN_COLUMNS.filter((_c, index) =>
    breakdown.some((row) => (row[index] ?? 0) > 0),
  ).map((c) => c.label);
  expect(breakdown.flat().reduce((sum, n) => sum + n, 0)).toBe(labels.length);
  return { tiers: rows, labels };
};

describe("divisionBreakdown", () => {
  test.each([
    [
      "LGN and RES count once in LGN/RES",
      3,
      ["LGN", "RES"],
      [3],
      ["LGN/RES", "LGN", "RES"],
    ],
    ["RES alone counts in LGN/RES", 3, ["RES"], [3], ["LGN/RES", "RES"]],
    ["untracked divisions are ignored", 8, ["NVY", "INT"], [7], ["NVY"]],
    ["a total of 0 is in no row", 0, ["LGN"], [], []],
    ["a negative total is in no row", -2, ["CENT"], [], []],
    ["the top tier", 5000, ["SUP-L"], [36], ["SUP-L"]],
  ] as const)("%s", (_name, total, codes, tiers, labels) => {
    expect(counts(total, [...codes])).toEqual({ tiers, labels });
  });
});
