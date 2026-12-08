import { describe, expect, test } from "vitest";
import {
  BREAKDOWN_COLUMNS,
  divisionBreakdown,
  divisionChoices,
  findDivision,
  grantsCapability,
  heldDivisionRoles,
  LEAVE,
  planMemberships,
  planSelection,
} from "./policy.ts";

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

describe("planMemberships", () => {
  const navy = { id: 1, discordRoleId: "navy-role" };
  const marines = { id: 2, discordRoleId: "marines-role" };
  const roleless = { id: 3, discordRoleId: null };
  const divisions = [navy, marines, roleless];

  test("adds a held role's division, removes an unheld one, and leaves matches and others alone", () => {
    const plan = planMemberships(
      divisions,
      [
        { userId: "u1", roleIds: ["navy-role", "other"] },
        { userId: "u2", roleIds: ["marines-role"] },
      ],
      [
        { id: 10, userId: "u1", divisionId: marines.id },
        { id: 11, userId: "u2", divisionId: marines.id },
        { id: 12, userId: "u3", divisionId: navy.id },
      ],
    );
    expect(plan).toEqual({
      add: [{ userId: "u1", divisionId: navy.id }],
      remove: [{ id: 10, userId: "u1", divisionId: marines.id }],
    });
  });

  test("never adds or removes a division without a role", () => {
    const kept = { id: 13, userId: "u1", divisionId: roleless.id };
    const plan = planMemberships(
      divisions,
      [{ userId: "u1", roleIds: [] }],
      [kept],
    );
    expect(plan).toEqual({ add: [], remove: [] });
  });

  test("the held division roles ignore other roles and their order", () => {
    expect(
      heldDivisionRoles(divisions, ["other", "navy-role", "marines-role"]),
    ).toEqual(heldDivisionRoles(divisions, ["marines-role", "navy-role"]));
  });
});

describe("planSelection", () => {
  const divisions = (
    [
      ["LGN", "LEGIONNAIRE"],
      ["NVY", "NAVY"],
      ["MRN", "MARINES"],
      ["SUP", "SUPPORT"],
      ["NVY-L", "LANCEARIUS"],
    ] as const
  ).map(([code, kind]) => ({ code, name: code, kind, discordRoleId: code }));
  const plan = (held: string, target: string) => {
    const result = planSelection(divisions, held.split(" "), target);
    if (!("edits" in result)) return result.kind;
    const edits = result.edits.map(
      (e) => `${e.edit === "add" ? "+" : "-"}${e.roleId}`,
    );
    return `${result.kind} ${edits.join(" ")}`;
  };

  test.each([
    [
      "a switch adds the chosen role before removing the old one",
      "LGN NVY NVY-L",
      "MRN",
      "joined +MRN -NVY",
    ],
    [
      "a run that stopped after its add finishes the removals",
      "LGN MRN NVY SUP",
      "MRN",
      "joined -NVY -SUP",
    ],
    [
      "holding only the chosen role changes nothing",
      "LGN MRN",
      "MRN",
      "already",
    ],
    [
      "leave removes every selectable role and nothing else",
      "LGN NVY SUP NVY-L",
      LEAVE,
      "left -NVY -SUP",
    ],
    ["leave with no division changes nothing", "LGN", LEAVE, "none"],
    ["a non-Legionnaire is refused a join", "NVY", "MRN", "refused"],
    ["a non-Legionnaire is refused a leave", "NVY", LEAVE, "refused"],
    ["a division that is not selectable is unknown", "LGN", "NVY-L", "unknown"],
  ])("%s", (_name, held, target, expected) => {
    expect(plan(held, target)).toBe(expected);
  });
});

const named = (code: string, name: string) => ({
  code,
  name,
  kind: "SPECIAL" as const,
  discordRoleId: null,
});

describe("division lookup", () => {
  const divisions = [
    named("NVY", "Navy"),
    named("NVY-L", "Navy Lancearius"),
    named("SEC", "Security"),
    named("CMDN", "Navy Commander"),
    named("TECH", "Tech Dept"),
    named("TECHDEPT", "Tech Department"),
  ];

  test.each([
    ["a code, in any case and with spaces", "  nvy-l ", "NVY-L"],
    ["a name", "navy commander", "CMDN"],
    ["the autocomplete label", "Tech Dept (TECH)", "TECH"],
    ["a code before another division's name", "tech", "TECH"],
    ["nothing for blank input", "  ", undefined],
    ["nothing for a partial name", "Nav", undefined],
  ])("findDivision matches %s", (_name, value, code) => {
    expect(findDivision(divisions, value)?.code).toBe(code);
  });

  test("autocomplete puts name prefixes first, then code prefixes, then by name", () => {
    const values = (query: string) =>
      divisionChoices(divisions, query).map((c) => c.value);
    expect(values("nav")).toEqual(["NVY", "CMDN", "NVY-L"]);
    expect(values("")).toEqual([
      "NVY",
      "CMDN",
      "NVY-L",
      "SEC",
      "TECHDEPT",
      "TECH",
    ]);
    expect(values("nvy")).toEqual(["NVY", "NVY-L"]);
    expect(divisionChoices(divisions, "sec")).toEqual([
      { name: "Security (SEC)", value: "SEC" },
    ]);
  });

  test("autocomplete returns at most 25 choices", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      named(`D${String(i).padStart(2, "0")}`, `Division ${i}`),
    );
    expect(divisionChoices(many, "div")).toHaveLength(25);
  });
});

test("staff, Centurion and Optio divisions, and divisions sharing their role, grant capabilities", () => {
  const divisions = [
    { code: "EXEC", kind: "STAFF", discordRoleId: "1" },
    { code: "CENT", kind: "LANCEARIUS", discordRoleId: "2" },
    { code: "OPT", kind: "LANCEARIUS", discordRoleId: "3" },
    { code: "ALIAS", kind: "SPECIAL", discordRoleId: "1" },
    { code: "NVY", kind: "NAVY", discordRoleId: "4" },
    { code: "SOL", kind: "SPECIAL", discordRoleId: null },
  ] as const;
  const granting = divisions.filter((d) => grantsCapability(d, divisions));
  expect(granting.map((d) => d.code)).toEqual(["EXEC", "CENT", "OPT", "ALIAS"]);
});
