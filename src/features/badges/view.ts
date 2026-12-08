import { progressFor, type Tier } from "../rank/policy.ts";
import {
  badgeEmoji,
  badgeName,
  merits,
  type BadgeEmojis,
} from "../rank/view.ts";

export function nextBadgeLine(total: number, emojis: BadgeEmojis): string {
  const { next, remaining } = progressFor(total);
  if (next === null || remaining === null) {
    return "You hold the highest merit badge";
  }
  return `Next badge: ${badgeName(next, emojis)} in **${merits(remaining)}**`;
}

export function badgeEarnedText(
  earned: Tier,
  total: number,
  emojis: BadgeEmojis,
): string {
  const yourBadge =
    badgeEmoji(earned, emojis) === null
      ? []
      : [`Your badge: ${badgeName(earned, emojis)}`];
  return [
    `Congratulations, Legionnaire! You've earned the **${earned.label}** merit badge!`,
    "",
    ...yourBadge,
    nextBadgeLine(total, emojis),
    "",
    `You have **${total} merits** total`,
  ].join("\n");
}
