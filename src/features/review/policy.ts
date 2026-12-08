import type { eventReviewDecisionKind } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import { planBadge, type BadgeRoles } from "../badges/policy.ts";
import { promotion } from "../rank/policy.ts";

export type Decision = (typeof eventReviewDecisionKind.enumValues)[number];

export interface Durations {
  readonly actualSeconds: number;
  readonly expectedMinutes: number | null;
}

export function durationSeconds(
  startedAt: Date | null,
  endedAt: Date | null,
): number {
  if (startedAt === null || endedAt === null) return 0;
  return Math.max(
    0,
    Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000),
  );
}

export function meritDenominator(durations: Durations): number {
  const { actualSeconds, expectedMinutes } = durations;
  return expectedMinutes === null
    ? actualSeconds
    : Math.min(actualSeconds, expectedMinutes * 60);
}

export function attendancePercent(
  attended: number,
  durations: Durations,
): number {
  const denominator = meritDenominator(durations);
  if (denominator <= 0) return 0;
  return Math.min(100, Math.floor((Math.max(0, attended) * 100) / denominator));
}

export function meritThreshold(durations: Durations): number | null {
  const denominator = meritDenominator(durations);
  return denominator > 0 ? Math.ceil(denominator / 2) : null;
}

export function defaultDecision(
  attendedSeconds: number,
  durations: Durations,
): Decision {
  const threshold = meritThreshold(durations);
  return threshold !== null && attendedSeconds >= threshold
    ? "MERIT"
    : "NO_MERIT";
}

export const REVIEW_PAGE_SIZE = 10;

export interface AwardedMember {
  readonly discordUserId: string;
  readonly points: number;
  readonly before?: number | undefined;
}

export interface PromotionItem {
  readonly key: string;
  readonly label: string;
  readonly total: number;
}

export type BadgeItem = PromotionItem & { roleIds: string[]; left: boolean };

export interface AwardedPlan {
  readonly badges: BadgeItem[];
  readonly dms: PromotionItem[];
}

export function planAwarded(
  roles: BadgeRoles,
  awarded: readonly AwardedMember[],
  members: readonly Member[],
  totals: ReadonlyMap<string, number>,
): AwardedPlan {
  const byId = new Map(members.map((member) => [member.userId, member]));
  const badgeRoleIds = new Set([
    ...roles.roleIds.values(),
    ...(roles.dividerRoleId === null ? [] : [roles.dividerRoleId]),
  ]);
  const badges: BadgeItem[] = [];
  const dms: PromotionItem[] = [];
  for (const { discordUserId: key, points, before } of awarded) {
    const label = `<@${key}>`;
    const member = byId.get(key);
    if (member === undefined) {
      badges.push({ key, label, total: 0, roleIds: [], left: true });
      continue;
    }
    if (member.isBot) continue;
    const total = totals.get(key) ?? 0;
    if (planBadge(roles, total, member.roleIds).kind === "change") {
      const roleIds = member.roleIds.filter((id) => badgeRoleIds.has(id));
      badges.push({ key, label, total, roleIds, left: false });
    }
    const prior = before ?? total - points;
    const after = before === undefined ? total : before + points;
    if (promotion(prior, after) !== null) {
      dms.push({ key, label, total: after });
    }
  }
  return { badges, dms };
}
