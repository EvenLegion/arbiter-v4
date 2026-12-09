import { setupProblem } from "../../actions/setup.ts";
import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import {
  defineAction,
  type ActionContext,
  type Services,
} from "../../actions/steps.ts";
import {
  checkBadgeRoles,
  countedTotals,
  planBadges,
  type BadgeRoleIssue,
  type BadgesPlan,
} from "../badges/policy.ts";
import {
  CONFIRM_BATCH,
  confirmBatches,
  reconcileBadge,
  settleBadges,
} from "../badges/reconcile.ts";
import { isMergedAccount, mergedAccounts } from "../members/store.ts";
import { meritTotals } from "../merits/store.ts";
import {
  memberReconciled,
  NOT_CONFIGURED,
  NOT_IN_SERVER,
  NOTHING_TO_DO,
  RERUN_AFTER_STOP,
  missingBadgeRoles,
  notManageable,
  reconciled,
} from "./reconcile-view.ts";

type Reader = Pick<
  Services,
  "db" | "discord" | "config" | "divisions" | "incidents"
>;

export async function readRoleIssues(app: Reader): Promise<BadgeRoleIssue[]> {
  const divisionRoleIds = app.divisions.list().map((d) => d.discordRoleId);
  const roles = await app.discord.listRoles();
  return checkBadgeRoles(app.config.badges, roles, divisionRoleIds);
}

async function checkReady(app: Reader): Promise<void> {
  if (app.config.badges.roleIds.size === 0) {
    throw setupProblem(app.incidents, NOT_CONFIGURED);
  }
  const issues = await readRoleIssues(app);
  const missing = issues.filter((issue) => issue.problem === "missing");
  if (missing.length > 0) {
    throw setupProblem(app.incidents, missingBadgeRoles(missing));
  }
  if (issues.length > 0) throw new UserError(...notManageable(issues));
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
  if (member === null || member.isBot) {
    throw new UserError(...NOT_IN_SERVER);
  }
  const [merged, totals] = await Promise.all([
    isMergedAccount(app.db, userId),
    meritTotals(app.db, [userId]),
  ]);
  const replaced = new Set(merged ? [userId] : []);
  return planBadges(app.config.badges, [member], totals, replaced);
}

const totalsOf = (app: Reader) => async (userIds: readonly string[]) => {
  const [totals, replaced] = await Promise.all([
    meritTotals(app.db, userIds),
    mergedAccounts(app.db, userIds),
  ]);
  return countedTotals(totals, replaced);
};

const plannedItem = z.object({
  key: z.string(),
  label: z.string(),
  total: z.number().int(),
  roleIds: z.array(z.string()),
});

export async function reconcileBadges(
  ctx: ActionContext,
  names = {
    plan: "plan",
    items: "members",
    confirm: "confirm",
    planLabel: "Plan",
    confirmLabel: "Confirm",
  },
): Promise<number> {
  const items = await ctx.step(
    names.plan,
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
    { label: names.planLabel, result: z.array(plannedItem) },
  );
  if (items.length === 0) return 0;
  const summary = await ctx.forEachItem(
    names.items,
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
  if (changed.length > 0) {
    await ctx.forEachItem(
      names.confirm,
      confirmBatches(changed),
      (batch) => settleBadges(ctx, batch.userIds, totalsOf(ctx)),
      {
        label: `${names.confirmLabel} (batches of ${CONFIRM_BATCH})`,
        required: false,
        remedy: "Run the same command again; it checks each member again.",
      },
    );
  }
  return items.length;
}

export const reconcileAllBadges = defineAction({
  kind: "rank.reconcile",
  input: z.object({}),
  bulk: true,
  singletonKey: () => "rank-sync",
  interruptedNote: RERUN_AFTER_STOP,
  async run(ctx) {
    const count = await reconcileBadges(ctx);
    return count === 0 ? NOTHING_TO_DO : reconciled(count);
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
