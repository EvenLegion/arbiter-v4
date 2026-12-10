import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { applyAndConfirm } from "../../actions/reconcile.ts";
import {
  defineAction,
  type ActionContext,
  type Services,
} from "../../actions/steps.ts";
import { syncMemberships } from "../divisions/sync.ts";
import {
  confirmNicknames,
  readSyncPlan,
  writeNickname,
} from "../nicknames/actions.ts";
import { countSync, needsApply, type SyncRow } from "../nicknames/policy.ts";
import { syncUsers } from "../nicknames/store.ts";
import { BADGE_REASONS } from "../badges/reconcile.ts";
import { reconcileBadges } from "../rank/actions.ts";
import {
  EMPTY_NICKNAME,
  planTransform,
  TRANSFORMS,
  transformReason,
  type Transform,
} from "./policy.ts";
import { NOT_STORED_REFUSAL } from "../nicknames/view.ts";
import { membersSynced, transformFinished } from "./view.ts";

const SYNC_REASON = "Development guild member sync";

const snowflake = z.string().regex(/^\d{17,20}$/);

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

type NicknameItem = z.infer<typeof nicknameItem>;

async function refuseOrWrite(
  item: NicknameItem,
  write: (item: NicknameItem) => Promise<void>,
): Promise<void> {
  if (item.problem !== null) {
    throw new UserError(
      item.problem,
      item.problem === EMPTY_NICKNAME
        ? "Set a base name with `/staff nickname set`."
        : "Set a shorter base name with `/staff nickname set`.",
    );
  }
  await write(item);
}

async function writtenNicknames(
  ctx: ActionContext,
  items: readonly NicknameItem[],
  write: (item: NicknameItem) => Promise<void>,
): Promise<readonly NicknameItem[]> {
  if (items.length === 0) return [];
  const summary = await ctx.forEachItem(
    "nicknames",
    items,
    (item) => refuseOrWrite(item, write),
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
    const saved = await syncMemberships(ctx);
    const planned = await ctx.step(
      "nicknames-plan",
      async () => {
        const rows = await readSyncPlan(ctx, { includeStaff: false });
        return nicknameItems(rows);
      },
      { label: "Nickname plan", result: z.array(nicknameItem) },
    );
    const options = { reason: SYNC_REASON, includeStaff: false };
    const { changed: written } = await applyAndConfirm(ctx, planned, {
      apply: {
        name: "nicknames",
        label: "Nicknames",
        one: (item) =>
          refuseOrWrite(item, () => writeNickname(ctx, item, options)),
      },
      confirm: {
        stored: "step",
        name: "nicknames-confirm",
        label: "Nickname confirm",
        remedy: "Run the sync again.",
        all: (items) => confirmNicknames(ctx, items, options),
      },
    });
    const badges =
      ctx.config.badges.roleIds.size === 0
        ? null
        : await reconcileBadges(ctx, {
            plan: "badges-plan",
            items: "badges",
            confirm: "badges-confirm",
            planLabel: "Badges: plan",
            confirmLabel: "Badges: confirm",
            reason: BADGE_REASONS.devSync,
          });
    return membersSynced({ ...saved, nicknames: written.length, badges });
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
        if (input.member !== undefined && rows.length === 0) {
          throw new UserError(...NOT_STORED_REFUSAL);
        }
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
    const written = await writtenNicknames(ctx, plan.items, (item) =>
      ctx.discord.setNickname(item.key, item.nickname, reason),
    );
    const notWritten = (plan.counts["change"] ?? 0) - written.length;
    return transformFinished(transform, {
      ...plan.counts,
      change: written.length,
      failed: (plan.counts["failed"] ?? 0) + notWritten,
    });
  },
});

export const devActions = [syncMembers, transformNicknames];
