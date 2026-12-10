import { DiscordError, type Discord, type Member } from "../../discord/port.ts";
import { settle, SETTLE_ROUNDS } from "../../actions/reconcile.ts";
import { planBadge, type BadgePlan, type BadgeRoles } from "./policy.ts";

export const BADGE_REASONS = {
  rankSync: "Staff merit badge sync",
  manualMerit: "Merit badge sync after manual merit",
  eventReview: "Merit badge sync after event review",
  roleChange: "Merit badge sync after member role change",
  rejoin: "Merit badge restore after member rejoined",
  devSync: "Development guild member sync",
  migrate: (oldId: string, newId: string) =>
    `Merit badge sync after /staff member migrate (${oldId} -> ${newId})`,
};

export type BadgeOutcome = BadgePlan | { readonly kind: "bot" };

export async function reconcileBadge(
  ctx: {
    readonly config: { readonly badges: BadgeRoles };
    readonly discord: Discord;
  },
  member: Pick<Member, "userId" | "roleIds" | "isBot">,
  total: number,
  reason: string,
): Promise<BadgeOutcome> {
  if (member.isBot) return { kind: "bot" };
  const plan = planBadge(ctx.config.badges, total, member.roleIds);
  if (plan.kind !== "change") return plan;
  const { discord } = ctx;
  const { userId } = member;
  if (plan.add !== null) {
    await discord.addRole(userId, plan.add, reason);
  }
  for (const roleId of plan.remove) {
    await discord.removeRole(userId, roleId, reason);
  }
  if (plan.addDivider !== null) {
    await discord.addRole(userId, plan.addDivider, reason);
  }
  if (plan.removeDivider !== null) {
    await discord.removeRole(userId, plan.removeDivider, reason);
  }
  return plan;
}

export type TotalOf = (userId: string) => Promise<number>;

export async function settleBadge(
  ctx: Parameters<typeof reconcileBadge>[0],
  userId: string,
  totalOf: TotalOf,
  reason: string,
  first?: Member,
): Promise<void> {
  await settle(
    [userId],
    async (pending, round) => {
      const member =
        round === 0 && first !== undefined
          ? first
          : await ctx.discord.fetchMember(userId);
      if (member === null) throw new DiscordError("unknown_member");
      const outcome = await reconcileBadge(
        ctx,
        member,
        await totalOf(userId),
        reason,
      );
      return outcome.kind === "change" ? pending : [];
    },
    () =>
      `Badge roles of ${userId} still changed after ${SETTLE_ROUNDS} rounds`,
  );
}

export type TotalsOf = (
  userIds: readonly string[],
) => Promise<ReadonlyMap<string, number>>;

export async function settleBadges(
  ctx: Parameters<typeof reconcileBadge>[0],
  userIds: readonly string[],
  totalsOf: TotalsOf,
  reason: string,
): Promise<void> {
  await settle(
    userIds,
    async (pending) => {
      const members = await Promise.all(
        pending.map((userId) => ctx.discord.fetchMember(userId)),
      );
      const totals = await totalsOf(pending);
      const changed: string[] = [];
      for (const member of members) {
        if (member === null) continue;
        const total = totals.get(member.userId) ?? 0;
        const outcome = await reconcileBadge(ctx, member, total, reason);
        if (outcome.kind === "change") changed.push(member.userId);
      }
      return changed;
    },
    (left) =>
      `Badge roles of ${left.length} members still changed after ${SETTLE_ROUNDS} rounds`,
  );
}
