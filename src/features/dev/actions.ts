import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import {
  defineAction,
  type ActionContext,
  type Services,
} from "../../actions/steps.ts";
import { reconcileDivisions } from "../divisions/reconcile.ts";
import {
  confirmNicknames,
  readSyncPlan,
  writeNickname,
} from "../nicknames/actions.ts";
import { countSync, needsApply, type SyncRow } from "../nicknames/policy.ts";
import { syncUsers } from "../nicknames/store.ts";
import { reconcileBadges } from "../rank/actions.ts";
import {
  planTransform,
  TRANSFORMS,
  transformReason,
  type Transform,
} from "./policy.ts";
import { membersSynced, transformFinished } from "./view.ts";

const SYNC_REASON = "Development guild member sync";

const snowflake = z.string().regex(/^\d{17,20}$/);

const savedSchema = z.object({
  members: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  replaced: z.number().int(),
});

const nicknameItem = z.object({
  key: z.string(),
  label: z.string(),
  nickname: z.string(),
  problem: z.string().nullable(),
});

const nicknameItems = (rows: readonly SyncRow[]) =>
  rows.filter(needsApply).map((row) => ({
    key: row.userId,
    label: `<@${row.userId}>`,
    nickname: row.planned ?? "",
    problem: row.action === "failed" ? row.reason : null,
  }));

async function setNicknames(
  ctx: ActionContext,
  items: readonly z.infer<typeof nicknameItem>[],
  write: (item: z.infer<typeof nicknameItem>) => Promise<void>,
): Promise<readonly z.infer<typeof nicknameItem>[]> {
  if (items.length === 0) return [];
  const summary = await ctx.forEachItem(
    "nicknames",
    items,
    async (item) => {
      if (item.problem !== null) throw new UserError(item.problem);
      await write(item);
    },
    { label: "Nicknames" },
  );
  const failed = new Set(summary.problems.map((problem) => problem.key));
  return items.filter((item) => !failed.has(item.key));
}

export const syncMembers = defineAction({
  kind: "dev.members-sync",
  input: z.object({}),
  bulk: true,
  singletonKey: () => "dev-members-sync",
  async run(ctx) {
    const humans = (await ctx.discord.listMembers()).filter((m) => !m.isBot);
    const saved = await ctx.commit(
      "members",
      async (tx) => {
        const divisions = ctx.divisions.list();
        const plan = await reconcileDivisions(tx, divisions, humans);
        return {
          members: humans.length,
          added: plan.add.length,
          removed: plan.remove.length,
          replaced: plan.merged.length,
        };
      },
      { label: "Users and divisions", result: savedSchema },
    );
    const planned = await ctx.step(
      "nicknames-plan",
      async () => {
        const rows = await readSyncPlan(ctx, { includeStaff: false });
        return nicknameItems(rows);
      },
      { label: "Nickname plan", result: z.array(nicknameItem) },
    );
    const written = await setNicknames(ctx, planned, (item) =>
      writeNickname(ctx, item, { reason: SYNC_REASON, includeStaff: false }),
    );
    if (written.length > 0) {
      await ctx.step(
        "nicknames-confirm",
        () =>
          confirmNicknames(ctx, written, {
            reason: SYNC_REASON,
            includeStaff: false,
          }),
        {
          label: "Nickname confirm (if not done, run the sync again)",
          required: false,
        },
      );
    }
    const badges =
      ctx.config.badges.roleIds.size === 0
        ? null
        : await reconcileBadges(ctx, {
            plan: "badges-plan",
            items: "badges",
            confirm: "badges-confirm",
            planLabel: "Badges: plan",
            confirmLabel: "Badges: confirm",
          });
    const nicknames = planned.filter((item) => item.problem === null).length;
    return membersSynced({ ...saved, nicknames, badges });
  },
});

type Reader = Pick<Services, "db" | "discord">;

export async function readTransformPlan(
  app: Reader,
  options: { readonly transform: Transform; readonly member?: string },
): Promise<SyncRow[]> {
  const { member: userId, transform } = options;
  const [members, users] = await Promise.all([
    userId === undefined
      ? app.discord.listMembers()
      : app.discord.getMember(userId).then((m) => (m === null ? [] : [m])),
    syncUsers(app.db, userId === undefined ? undefined : [userId]),
  ]);
  return planTransform(transform, users, members);
}

const countsSchema = z.record(z.string(), z.number().int());

export const transformNicknames = defineAction({
  kind: "dev.nickname-transform",
  input: z.object({ action: z.enum(TRANSFORMS), member: snowflake.optional() }),
  bulk: true,
  singletonKey: () => "dev-nickname-transform",
  async run(ctx, input) {
    const transform = input.action;
    const plan = await ctx.step(
      "plan",
      async () => {
        const rows = await readTransformPlan(ctx, {
          transform,
          ...(input.member === undefined ? {} : { member: input.member }),
        });
        return { items: nicknameItems(rows), counts: countSync(rows) };
      },
      {
        label: "Plan",
        result: z.object({
          items: z.array(nicknameItem),
          counts: countsSchema,
        }),
      },
    );
    const reason = transformReason(transform);
    await setNicknames(ctx, plan.items, (item) =>
      ctx.discord.setNickname(item.key, item.nickname, reason),
    );
    return transformFinished(transform, plan.counts);
  },
});

export const devActions = [syncMembers, transformNicknames];
