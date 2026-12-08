import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction, type Services } from "../../actions/steps.ts";
import {
  checkBadgeRoles,
  planBadges,
  type BadgeRoleIssue,
  type BadgesPlan,
} from "../badges/policy.ts";
import { reconcileBadge, settleBadges } from "../badges/reconcile.ts";
import { isMergedAccount, mergedAccounts } from "../members/store.ts";
import { meritTotals } from "../merits/store.ts";
import {
  memberReconciled,
  NOT_CONFIGURED,
  NOT_IN_SERVER,
  NOTHING_TO_DO,
  notManageable,
  REPLACED,
  reconciled,
} from "./reconcile-view.ts";

type Reader = Pick<Services, "db" | "discord" | "config">;

export async function readRoleIssues(app: Reader): Promise<BadgeRoleIssue[]> {
  return checkBadgeRoles(app.config.badges, await app.discord.listRoles());
}

async function checkReady(app: Reader): Promise<void> {
  if (app.config.badges.roleIds.size === 0) {
    throw new UserError(NOT_CONFIGURED);
  }
  const issues = await readRoleIssues(app);
  if (issues.length > 0) throw new UserError(notManageable(issues));
}

export async function readPlan(app: Reader): Promise<BadgesPlan> {
  const [members, totals, replaced] = await Promise.all([
    app.discord.listMembers(),
    meritTotals(app.db),
    mergedAccounts(app.db),
  ]);
  return planBadges(app.config.badges, members, totals, replaced);
}

export async function readMemberPlan(
  app: Reader,
  userId: string,
  fresh: boolean,
): Promise<BadgesPlan> {
  const member = await (fresh
    ? app.discord.fetchMember(userId)
    : app.discord.getMember(userId));
  if (member === null || member.isBot) throw new UserError(NOT_IN_SERVER);
  if (await isMergedAccount(app.db, userId)) throw new UserError(REPLACED);
  const totals = await meritTotals(app.db, [userId]);
  return planBadges(app.config.badges, [member], totals, new Set());
}

const totalsOf = (app: Reader) => (userIds: readonly string[]) =>
  meritTotals(app.db, userIds);

const plannedItem = z.object({
  key: z.string(),
  label: z.string(),
  total: z.number().int(),
  roleIds: z.array(z.string()),
});

export const CONFIRM_BATCH = 20;

function confirmBatches(userIds: readonly string[]) {
  const count = Math.ceil(userIds.length / CONFIRM_BATCH);
  return Array.from({ length: count }, (_, n) => {
    const start = n * CONFIRM_BATCH;
    const batch = userIds.slice(start, start + CONFIRM_BATCH);
    const label = `Members ${start + 1} to ${start + batch.length} of ${userIds.length}`;
    return { key: String(n + 1), label, userIds: batch };
  });
}

export const reconcileAllBadges = defineAction({
  kind: "rank.reconcile",
  input: z.object({}),
  bulk: true,
  singletonKey: () => "rank-sync",
  async run(ctx) {
    const items = await ctx.step(
      "plan",
      async () => {
        await checkReady(ctx);
        const plan = await readPlan(ctx);
        return plan.members
          .filter((member) => member.change)
          .map((member) => ({
            key: member.userId,
            label: `<@${member.userId}>`,
            total: member.total,
            roleIds: [...member.badgeRoleIds],
          }));
      },
      { label: "Plan", result: z.array(plannedItem) },
    );
    if (items.length === 0) return NOTHING_TO_DO;
    const summary = await ctx.forEachItem(
      "members",
      items,
      async (item) => {
        const member = { userId: item.key, roleIds: item.roleIds };
        await reconcileBadge(ctx, { ...member, isBot: false }, item.total);
      },
      { label: "Badge roles" },
    );
    const problems = new Set(summary.problems.map((problem) => problem.key));
    const changed = items.flatMap((item) =>
      problems.has(item.key) ? [] : [item.key],
    );
    await ctx.forEachItem(
      "confirm",
      confirmBatches(changed),
      (batch) => settleBadges(ctx, batch.userIds, totalsOf(ctx)),
      { label: "Confirm", required: false },
    );
    return reconciled(items.length);
  },
});

export const reconcileMemberBadge = defineAction({
  kind: "rank.reconcile-member",
  input: z.object({ member: z.string().regex(/^\d{17,20}$/) }),
  async run(ctx, input) {
    const planned = await ctx.step(
      "plan",
      async () => {
        await checkReady(ctx);
        const plan = await readMemberPlan(ctx, input.member, true);
        const [member] = plan.members;
        if (member === undefined || !member.change) return null;
        return { total: member.total, roleIds: [...member.badgeRoleIds] };
      },
      {
        label: "Plan",
        result: plannedItem.omit({ key: true, label: true }).nullable(),
      },
    );
    if (planned === null) return memberReconciled(input.member, false);
    await ctx.step(
      "badge",
      async () => {
        const member = { userId: input.member, roleIds: planned.roleIds };
        await reconcileBadge(ctx, { ...member, isBot: false }, planned.total);
        await settleBadges(ctx, [input.member], totalsOf(ctx));
      },
      { label: "Badge role" },
    );
    return memberReconciled(input.member, true);
  },
});

export const rankActions = [reconcileAllBadges, reconcileMemberBadge];
