import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { badgeEarnedText, nextBadgeLine } from "../badges/view.ts";
import { tierFor, type Progress } from "../rank/policy.ts";
import {
  badgeFields,
  badgeName,
  COLOR,
  row,
  type BadgeEmojis,
} from "../rank/view.ts";
import { signed } from "./policy.ts";
import type { HistoryEntry, MeritSummary } from "./store.ts";

function trim(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max
    ? trimmed
    : `${trimmed.slice(0, Math.max(0, max - 1))}...`;
}

function entryText(entry: HistoryEntry): string {
  const when = `<t:${Math.floor(entry.createdAt.getTime() / 1000)}:f>`;
  const amount = entry.points >= 0 ? `+${entry.points}` : `${entry.points}`;
  return [
    `**${amount} merits** (${trim(entry.typeName, 100)}) ${when}`,
    `Awarded by: ${trim(entry.awardedByName, 100)}`,
    `Event: ${trim(entry.event?.name ?? "No linked event", 140)}`,
    `Reason: ${trim(entry.reason ?? "No reason provided", 180)}`,
  ].join("\n");
}

const pageButton = (
  label: string,
  targetUserId: string,
  target: number,
  pages: number,
): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  custom_id: customId("merits:page", targetUserId, target),
  disabled: target < 1 || target > pages,
});

export function historyView(options: {
  readonly targetUserId: string;
  readonly name: string;
  readonly summary: MeritSummary;
  readonly entries: readonly HistoryEntry[];
  readonly page: number;
  readonly pages: number;
  readonly progress: Progress;
  readonly emojis: BadgeEmojis;
}): Message {
  const { targetUserId, summary, entries, page, pages } = options;
  return {
    embeds: [
      {
        title: `Merits for ${options.name}`,
        color: COLOR,
        description:
          entries.length === 0
            ? "No merit awards found."
            : entries.map(entryText).join("\n\n"),
        fields: [
          { name: "Total Merits", value: String(summary.total), inline: true },
          { name: "Merit Awards", value: String(summary.awards), inline: true },
          {
            name: "Merit Awarding Events",
            value: String(summary.events),
            inline: true,
          },
          ...badgeFields(options.progress, options.emojis),
        ],
      },
    ],
    components: [
      row(
        pageButton("Prev", targetUserId, page - 1, pages),
        {
          type: ComponentType.Button,
          style: ButtonStyle.Secondary,
          label: `Page ${page}/${pages}`,
          custom_id: customId("merits:position", targetUserId, page),
          disabled: true,
        },
        pageButton("Next", targetUserId, page + 1, pages),
      ),
    ],
  };
}

export interface GivenAward {
  readonly awarderName: string;
  readonly typeName: string;
  readonly points: number;
  readonly reason: string | null;
  readonly eventName: string | null;
  readonly total: number;
}

export const givenHeadline = (award: GivenAward, memberId: string): string =>
  `${signed(award.points)} to <@${memberId}> (total ${award.total})`;

export function awardDm(award: GivenAward, emojis: BadgeEmojis): Message {
  const { points, total } = award;
  const unit = Math.abs(points) === 1 ? "merit" : "merits";
  const lines = [
    `**${award.awarderName}** gave you **${award.typeName}**`,
    `Your merits were adjusted by: **${signed(points)} ${unit}**`,
    `Reason: ${award.reason ?? "Not provided"}`,
    ...(award.eventName === null ? [] : [`Related event: ${award.eventName}`]),
  ];
  const earned = tierFor(total);
  const before = tierFor(Math.max(0, total - points));
  if (earned !== null && earned.tier > (before?.tier ?? 0)) {
    lines.push("", badgeEarnedText(earned, total, emojis));
  } else {
    const current =
      earned === null ? "**No badge yet**" : badgeName(earned, emojis);
    lines.push(
      `You have **${total} merits** total`,
      `Current badge: ${current}`,
      nextBadgeLine(total, emojis),
    );
  }
  return { content: lines.join("\n") };
}

export const badgeRemedy = (memberId: string) =>
  `Move my role above the badge roles, then run \`/staff rank sync apply:True\` with member <@${memberId}>.`;
