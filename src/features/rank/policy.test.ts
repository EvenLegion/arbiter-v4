import { describe, expect, test } from "vitest";
import {
  ladderPage,
  progressFor,
  promotion,
  rankCounts,
  share,
  TIERS,
  tierFor,
} from "./policy.ts";

describe("tierFor", () => {
  test("has v3's 36 floors", () => {
    expect(TIERS.map((t) => t.floor)).toEqual([
      1, 2, 3, 4, 5, 6, 8, 11, 14, 18, 22, 27, 32, 40, 48, 60, 72, 86, 100, 116,
      134, 154, 174, 194, 214, 240, 267, 307, 347, 400, 467, 547, 640, 747, 867,
      1000,
    ]);
    expect(TIERS[0]?.label).toBe("Ferrum I");
    expect(TIERS[35]?.label).toBe("Supra Omnia III");
  });

  test.each(TIERS.map((tier, index) => [tier.label, tier, index] as const))(
    "%s: one below, at and one above its floor",
    (_label, tier, index) => {
      const previous = TIERS[index - 1] ?? null;
      const next = TIERS[index + 1];
      expect(tierFor(tier.floor - 1)).toEqual(previous);
      expect(tierFor(tier.floor)).toEqual(tier);
      expect(tierFor(tier.floor + 1)).toEqual(
        next?.floor === tier.floor + 1 ? next : tier,
      );
    },
  );

  test("totals of 0 and below are unranked", () => {
    expect(tierFor(0)).toBeNull();
    expect(tierFor(-5)).toBeNull();
    expect(progressFor(-2)).toMatchObject({
      current: null,
      next: TIERS[0],
      remaining: 3,
      percent: 0,
    });
  });
});

describe("progressFor", () => {
  test("measures from the current floor to the next", () => {
    expect(progressFor(9)).toMatchObject({
      current: TIERS[6],
      next: TIERS[7],
      remaining: 2,
      percent: 33,
    });
  });

  test("the top rank shows 100%", () => {
    expect(progressFor(1000)).toMatchObject({
      current: TIERS[35],
      next: null,
      remaining: null,
      percent: 100,
    });
    expect(progressFor(5000).percent).toBe(100);
  });
});

describe("rankCounts", () => {
  test("counts members only, with no total as unranked", () => {
    const totals = new Map([
      ["a", 0],
      ["b", 3],
      ["c", 1000],
      ["not-a-member", 50],
    ]);
    const counts = rankCounts(["a", "b", "c", "d"], totals);
    expect(counts.members).toBe(4);
    expect(counts.unranked).toBe(2);
    expect(counts.byTier[2]).toBe(1);
    expect(counts.byTier[35]).toBe(1);
    expect(counts.byTier.reduce((sum, n) => sum + n, 0)).toBe(2);
  });
});

describe("promotion", () => {
  test.each([
    ["first rank", 0, 1, { previous: null, current: TIERS[0], levelUp: true }],
    ["same tier", 9, 10, null],
    ["demotion", 14, 8, null],
    ["still unranked", -1, 0, null],
    [
      "section",
      1,
      2,
      { previous: TIERS[0], current: TIERS[1], levelUp: false },
    ],
    ["level", 6, 8, { previous: TIERS[5], current: TIERS[6], levelUp: true }],
  ] as const)("%s", (_name, before, after, expected) => {
    expect(promotion(before, after)).toEqual(expected);
  });
});

describe("ladder pages and shares", () => {
  test.each([
    [1, 1],
    [4, 4],
    [0, 1],
    [5, 4],
    [Number.NaN, 1],
    [2.5, 1],
  ])("page %s shows page %s", (requested, page) => {
    expect(ladderPage(requested)).toBe(page);
  });

  test("shares are to one decimal and 0% with no members", () => {
    expect(share(1, 3)).toBe("33.3%");
    expect(share(3, 3)).toBe("100%");
    expect(share(0, 0)).toBe("0%");
  });
});
