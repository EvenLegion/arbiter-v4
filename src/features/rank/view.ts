import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIEmbedField,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import {
  LADDER_PAGES,
  share,
  TIERS,
  TIERS_PER_PAGE,
  type Progress,
  type RankCounts,
  type Tier,
} from "./policy.ts";

export const COLOR = 0x2563eb;

const BAR_WIDTH = 12;

export type BadgeEmojis = ReadonlyMap<number, string>;

export function badgeEmoji(
  tier: Tier | null,
  emojis: BadgeEmojis,
): string | null {
  const id = tier === null ? undefined : emojis.get(tier.tier);
  if (tier === null || id === undefined) return null;
  return `<:${tier.label.toLowerCase().replace(/\s+/g, "_")}:${id}>`;
}

function bar(ratio: number): string {
  const filled = Math.round(Math.max(0, Math.min(1, ratio)) * BAR_WIDTH);
  return `[${"=".repeat(filled)}${"-".repeat(BAR_WIDTH - filled)}]`;
}

export function badgeName(tier: Tier, emojis: BadgeEmojis): string {
  return [badgeEmoji(tier, emojis), `**${tier.label}**`]
    .filter(Boolean)
    .join(" ");
}

export const merits = (count: number) =>
  `${count} merit${count === 1 ? "" : "s"}`;

export function row(
  ...buttons: APIButtonComponent[]
): APIActionRowComponent<APIButtonComponent> {
  return { type: ComponentType.ActionRow, components: buttons };
}

export function badgeFields(
  progress: Progress,
  emojis: BadgeEmojis,
): APIEmbedField[] {
  const current = badgeEmoji(progress.current, emojis);
  const badge =
    progress.current === null
      ? "No badge yet"
      : [current, progress.current.label].filter(Boolean).join(" ");
  const toNext =
    progress.next === null || progress.remaining === null
      ? "Highest badge reached"
      : [
          [current, bar(progress.ratio), badgeEmoji(progress.next, emojis)]
            .filter(Boolean)
            .concat(`${progress.percent}%`)
            .join(" "),
          `${merits(progress.remaining)} to ${progress.next.label}`,
        ].join("\n");
  return [
    { name: "Current Badge", value: badge, inline: true },
    { name: "Badge Progress", value: toNext, inline: false },
  ];
}

export function rankView(options: {
  readonly name: string;
  readonly total: number;
  readonly progress: Progress;
  readonly emojis: BadgeEmojis;
}): Message {
  const { name, total, progress, emojis } = options;
  return {
    embeds: [
      {
        title: `Rank for ${name}`,
        color: COLOR,
        fields: [
          { name: "Total Merits", value: String(total), inline: true },
          ...badgeFields(progress, emojis),
        ],
      },
    ],
    components: [
      row({
        type: ComponentType.Button,
        style: ButtonStyle.Secondary,
        label: "Browse ranks",
        custom_id: customId("rank:browse", 1),
      }),
    ],
  };
}

const arrow = (label: string, target: number): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  custom_id: customId("rank:browse", target),
  disabled: target < 1 || target > LADDER_PAGES,
});

export function ladderView(options: {
  readonly page: number;
  readonly counts: RankCounts;
  readonly emojis: BadgeEmojis;
}): Message {
  const { page, counts, emojis } = options;
  const tiers = TIERS.slice((page - 1) * TIERS_PER_PAGE, page * TIERS_PER_PAGE);
  const first = tiers[0]?.levelName ?? "";
  const last = tiers.at(-1)?.levelName ?? "";
  const line = (label: string, count: number) =>
    `${label}: ${count} (${share(count, counts.members)})`;
  const lines = tiers.map((tier) =>
    line(badgeName(tier, emojis), counts.byTier[tier.tier - 1] ?? 0),
  );
  return {
    embeds: [
      {
        title: `Merit Badge List (${first}-${last})`,
        color: COLOR,
        description: [
          "Counts are based on current merit totals and current server members.",
          "",
          ...lines,
          "",
          line("Unranked", counts.unranked),
        ].join("\n"),
        footer: {
          text: `Page ${page}/${LADDER_PAGES} · ${counts.members} members`,
        },
      },
    ],
    components: [row(arrow("Prev", page - 1), arrow("Next", page + 1))],
  };
}
