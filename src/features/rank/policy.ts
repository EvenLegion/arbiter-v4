export type Section = "I" | "II" | "III";

export interface Tier {
  readonly tier: number;
  readonly level: number;
  readonly levelName: string;
  readonly section: Section;
  readonly floor: number;
  readonly label: string;
}

const SECTIONS: readonly Section[] = ["I", "II", "III"];

const LEVELS: readonly (readonly [
  string,
  readonly [number, number, number],
])[] = [
  ["Ferrum", [1, 2, 3]],
  ["Aes", [4, 5, 6]],
  ["Argentum", [8, 11, 14]],
  ["Aurum", [18, 22, 27]],
  ["Smaragdus", [32, 40, 48]],
  ["Sapphirus", [60, 72, 86]],
  ["Amethystus", [100, 116, 134]],
  ["Adamas", [154, 174, 194]],
  ["Obsianus", [214, 240, 267]],
  ["Sanguis", [307, 347, 400]],
  ["Aquila", [467, 547, 640]],
  ["Supra Omnia", [747, 867, 1000]],
];

export const TIERS: readonly Tier[] = LEVELS.flatMap(
  ([levelName, floors], levelIndex) =>
    floors.map((floor, sectionIndex) => {
      const section = SECTIONS[sectionIndex] ?? "I";
      return {
        tier: levelIndex * SECTIONS.length + sectionIndex + 1,
        level: levelIndex + 1,
        levelName,
        section,
        floor,
        label: `${levelName} ${section}`,
      };
    }),
);

export function tierFor(total: number): Tier | null {
  let found: Tier | null = null;
  for (const tier of TIERS) {
    if (tier.floor > total) break;
    found = tier;
  }
  return found;
}

export interface Progress {
  readonly current: Tier | null;
  readonly next: Tier | null;
  readonly remaining: number | null;
  readonly ratio: number;
  readonly percent: number;
}

export function progressFor(total: number): Progress {
  const current = tierFor(total);
  const next = TIERS[current?.tier ?? 0] ?? null;
  if (next === null) {
    return { current, next, remaining: null, ratio: 1, percent: 100 };
  }
  const floor = current?.floor ?? 0;
  const into = Math.max(0, total - floor);
  const ratio = Math.min(1, into / Math.max(1, next.floor - floor));
  return {
    current,
    next,
    remaining: Math.max(0, next.floor - total),
    ratio,
    percent: Math.round(ratio * 100),
  };
}

export interface Promotion {
  readonly previous: Tier | null;
  readonly current: Tier;
  readonly levelUp: boolean;
}

export function promotion(
  previousTotal: number,
  currentTotal: number,
): Promotion | null {
  const previous = tierFor(previousTotal);
  const current = tierFor(currentTotal);
  if (
    current === null ||
    (previous !== null && current.tier <= previous.tier)
  ) {
    return null;
  }
  return {
    previous,
    current,
    levelUp: previous === null || current.level > previous.level,
  };
}

export interface RankCounts {
  readonly members: number;
  readonly unranked: number;
  readonly byTier: readonly number[];
}

export function rankCounts(
  memberIds: readonly string[],
  totals: ReadonlyMap<string, number>,
): RankCounts {
  const byTier = TIERS.map(() => 0);
  const unique = new Set(memberIds);
  let unranked = 0;
  for (const id of unique) {
    const tier = tierFor(totals.get(id) ?? 0);
    if (tier === null) unranked += 1;
    else byTier[tier.tier - 1] = (byTier[tier.tier - 1] ?? 0) + 1;
  }
  return { members: unique.size, unranked, byTier };
}

export function share(count: number, members: number): string {
  if (members === 0) return "0%";
  return `${Math.round((count / members) * 1000) / 10}%`;
}

export const TIERS_PER_PAGE = 9;

export const LADDER_PAGES = Math.ceil(TIERS.length / TIERS_PER_PAGE);

export function ladderPage(requested: number): number {
  if (!Number.isInteger(requested)) return 1;
  return Math.min(Math.max(1, requested), LADDER_PAGES);
}
