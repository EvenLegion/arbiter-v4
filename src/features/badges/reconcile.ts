import { DiscordError, type Discord, type Member } from "../../discord/port.ts";
import { planBadge, type BadgePlan, type BadgeRoles } from "./policy.ts";

export const BADGE_REASON = "Merit badge sync";

export type BadgeOutcome = BadgePlan | { readonly kind: "bot" };

export async function reconcileBadge(
  ctx: {
    readonly config: { readonly badges: BadgeRoles };
    readonly discord: Discord;
  },
  member: Pick<Member, "userId" | "roleIds" | "isBot">,
  total: number,
): Promise<BadgeOutcome> {
  if (member.isBot) return { kind: "bot" };
  const plan = planBadge(ctx.config.badges, total, member.roleIds);
  if (plan.kind !== "change") return plan;
  const { discord } = ctx;
  const { userId } = member;
  if (plan.add !== null) {
    await discord.addRole(userId, plan.add, BADGE_REASON);
  }
  for (const roleId of plan.remove) {
    await discord.removeRole(userId, roleId, BADGE_REASON);
  }
  if (plan.addDivider !== null) {
    await discord.addRole(userId, plan.addDivider, BADGE_REASON);
  }
  if (plan.removeDivider !== null) {
    await discord.removeRole(userId, plan.removeDivider, BADGE_REASON);
  }
  return plan;
}

export const BADGE_ROUNDS = 3;

export type TotalOf = (userId: string) => Promise<number>;

export async function settleBadge(
  ctx: Parameters<typeof reconcileBadge>[0],
  userId: string,
  totalOf: TotalOf,
  first?: Member,
): Promise<void> {
  for (let round = 0; round < BADGE_ROUNDS; round += 1) {
    const member =
      round === 0 && first !== undefined
        ? first
        : await ctx.discord.fetchMember(userId);
    if (member === null) throw new DiscordError("unknown_member");
    const outcome = await reconcileBadge(ctx, member, await totalOf(userId));
    if (outcome.kind !== "change") return;
  }
  throw new DiscordError(
    "unavailable",
    `Badge roles of ${userId} still changed after ${BADGE_ROUNDS} rounds`,
  );
}

export type TotalsOf = (
  userIds: readonly string[],
) => Promise<ReadonlyMap<string, number>>;

export async function settleBadges(
  ctx: Parameters<typeof reconcileBadge>[0],
  userIds: readonly string[],
  totalsOf: TotalsOf,
): Promise<void> {
  let pending = userIds;
  for (let round = 0; round < BADGE_ROUNDS; round += 1) {
    if (pending.length === 0) return;
    const members = await Promise.all(
      pending.map((userId) => ctx.discord.fetchMember(userId)),
    );
    const totals = await totalsOf(pending);
    const changed: string[] = [];
    for (const member of members) {
      if (member === null) continue;
      const total = totals.get(member.userId) ?? 0;
      const outcome = await reconcileBadge(ctx, member, total);
      if (outcome.kind === "change") changed.push(member.userId);
    }
    pending = changed;
  }
  if (pending.length === 0) return;
  throw new DiscordError(
    "unavailable",
    `Badge roles of ${pending.length} members still changed after ${BADGE_ROUNDS} rounds`,
  );
}

export const CONFIRM_BATCH = 20;

export function confirmBatches(userIds: readonly string[]) {
  const count = Math.ceil(userIds.length / CONFIRM_BATCH);
  return Array.from({ length: count }, (_, n) => {
    const start = n * CONFIRM_BATCH;
    const batch = userIds.slice(start, start + CONFIRM_BATCH);
    const label = `Members ${start + 1} to ${start + batch.length} of ${userIds.length}`;
    return { key: String(n + 1), label, userIds: batch };
  });
}
