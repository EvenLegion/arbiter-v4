import type { Discord, Member } from "../../discord/port.ts";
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
