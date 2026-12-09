import { z } from "zod";
import { settle, SETTLE_ROUNDS } from "../../actions/reconcile.ts";
import { ItemWarning, UserError } from "../../actions/errors.ts";
import {
  defineAction,
  type ActionContext,
  type Services,
} from "../../actions/steps.ts";
import { DiscordError, type Member } from "../../discord/port.ts";
import { nicknameStep, profile, settleDivisions } from "../members/actions.ts";
import { isMergedAccount, saveBaseNickname } from "../members/store.ts";
import {
  buildNickname,
  countSync,
  NICKNAME_MAX_LENGTH,
  NicknameTooLong,
  needsApply,
  planSync,
  staleNicknames,
  SYNC_ACTIONS,
  type SyncMember,
  type SyncRow,
} from "./policy.ts";
import { settleNickname } from "./reconcile.ts";
import { nicknameInputs, syncUsers } from "./store.ts";
import {
  BECAME_STAFF,
  CANNOT_RENAME,
  memberSynced,
  NOT_IN_SERVER,
  NOT_IN_SERVER_NEXT,
  REPLACED,
  REPLACED_NEXT,
  nicknameSaved,
  syncFinished,
} from "./view.ts";

const SET_REASON = "Staff nickname update sync";
const SYNC_REASON = "Staff nickname sync";

const snowflake = z.string().regex(/^\d{17,20}$/);

type Reader = Pick<Services, "db" | "discord" | "divisions">;

const syncMember = (app: Reader, member: Member): SyncMember => ({
  ...member,
  isStaff: app.divisions.capabilities(member.roleIds).staff,
});

function heldDivisions(app: Reader, roleIds: readonly string[]) {
  const held = new Set(roleIds);
  return app.divisions
    .list()
    .filter((d) => d.discordRoleId !== null && held.has(d.discordRoleId));
}

async function becameStaff(ctx: ActionContext, userId: string) {
  const member = await ctx.discord.getMember(userId);
  return member !== null && syncMember(ctx, member).isStaff;
}

export async function writeNickname(
  ctx: ActionContext,
  item: { readonly key: string; readonly nickname: string },
  options: { readonly reason: string; readonly includeStaff: boolean },
): Promise<void> {
  if (!options.includeStaff && (await becameStaff(ctx, item.key))) {
    throw new ItemWarning(BECAME_STAFF);
  }
  try {
    await ctx.discord.setNickname(item.key, item.nickname, options.reason);
  } catch (error) {
    if (error instanceof DiscordError && error.kind === "permission") {
      throw new ItemWarning(CANNOT_RENAME);
    }
    throw error;
  }
}

export async function readSyncPlan(
  app: Reader,
  options: { readonly member?: string; readonly includeStaff: boolean },
): Promise<SyncRow[]> {
  const { member: userId, includeStaff } = options;
  const [members, users] = await Promise.all([
    userId === undefined
      ? app.discord.listMembers()
      : app.discord.getMember(userId).then((m) => (m === null ? [] : [m])),
    syncUsers(app.db, userId === undefined ? undefined : [userId]),
  ]);
  const read = members.map((member) => syncMember(app, member));
  return planSync(users, read, { includeStaff });
}

const memberRead = profile.extend({
  roleIds: z.array(z.string()).optional(),
});

export const setNickname = defineAction({
  kind: "nickname.set",
  input: z.object({
    member: snowflake,
    name: z.string().trim().min(1).max(NICKNAME_MAX_LENGTH),
  }),
  async run(ctx, { member: userId, name }) {
    const member = await ctx.step(
      "member",
      async () => {
        const read = await ctx.discord.fetchMember(userId);
        if (read === null || read.isBot)
          throw new UserError(NOT_IN_SERVER, NOT_IN_SERVER_NEXT);
        return { ...read, roleIds: [...read.roleIds] };
      },
      { label: "Member read", result: memberRead },
    );
    await ctx.commit(
      "save",
      async (tx) => {
        const saved = await saveBaseNickname(tx, member, name);
        if (saved.merged) throw new UserError(REPLACED, REPLACED_NEXT);
        const stored = await nicknameInputs(tx, userId);
        const roleless = new Set(
          ctx.divisions
            .list()
            .filter((d) => d.discordRoleId === null)
            .map((d) => d.id),
        );
        buildNickname(name, [
          ...heldDivisions(ctx, member.roleIds ?? []),
          ...(stored?.divisions ?? []).filter((d) => roleless.has(d.id)),
        ]);
      },
      { label: "Base nickname saved" },
    );
    const settled = await settleDivisions(ctx, userId);
    if (settled.kind !== "settled") {
      return nicknameSaved(userId, name, { kind: "missing" });
    }
    const { outcome } = await nicknameStep(
      ctx,
      userId,
      { includeStaff: true, reason: SET_REASON },
      settled.member,
    );
    return nicknameSaved(userId, name, outcome);
  },
});

const synced = z.object({
  kind: z.enum(["set", "unchanged", "staff", "owner", "missing"]),
  nickname: z.string().nullable(),
});

type Synced = z.infer<typeof synced>;

export const syncMemberNickname = defineAction({
  kind: "nickname.sync-member",
  input: z.object({ member: snowflake, include_staff: z.boolean().optional() }),
  async run(ctx, input) {
    const userId = input.member;
    const result = await ctx.step(
      "nickname",
      async (): Promise<Synced> => {
        const member = await ctx.discord.fetchMember(userId);
        if (member === null || member.isBot)
          throw new UserError(NOT_IN_SERVER, NOT_IN_SERVER_NEXT);
        if (await isMergedAccount(ctx.db, userId)) {
          throw new UserError(REPLACED, REPLACED_NEXT);
        }
        const includeStaff = input.include_staff ?? false;
        const options = { includeStaff, reason: SYNC_REASON };
        const outcome = await settleNickname(ctx, userId, options, member);
        if (outcome.kind === "missing")
          return { kind: "missing", nickname: null };
        if (outcome.kind === "skip")
          return { kind: outcome.reason, nickname: null };
        const changed = outcome.nickname !== member.nickname;
        const kind = changed ? "set" : "unchanged";
        return { kind, nickname: outcome.nickname };
      },
      { label: "Nickname", result: synced },
    );
    return memberSynced(userId, result);
  },
});

const plannedItem = z.object({
  key: z.string(),
  label: z.string(),
  nickname: z.string(),
  tooLong: z.boolean(),
});

const planResult = z.object({
  items: z.array(plannedItem),
  counts: z.record(z.enum(SYNC_ACTIONS), z.number().int()),
});

export async function confirmNicknames(
  ctx: ActionContext,
  items: readonly { readonly key: string; readonly nickname: string }[],
  options: { readonly reason: string; readonly includeStaff: boolean },
): Promise<void> {
  const { reason, includeStaff } = options;
  let written = new Map(items.map((item) => [item.key, item.nickname]));
  await settle(
    [...written.keys()],
    async () => {
      const users = await syncUsers(ctx.db, [...written.keys()]);
      const kept = new Map<string, string>();
      for (const [userId, nickname] of staleNicknames(users, written)) {
        if (!includeStaff && (await becameStaff(ctx, userId))) continue;
        await ctx.discord.setNickname(userId, nickname, reason);
        kept.set(userId, nickname);
      }
      written = kept;
      return [...kept.keys()];
    },
    () => `Nicknames still changed after ${SETTLE_ROUNDS} confirm rounds`,
  );
}

export const syncNicknames = defineAction({
  kind: "nickname.sync",
  input: z.object({ include_staff: z.boolean().optional() }),
  bulk: true,
  singletonKey: () => "nickname-sync",
  async run(ctx, input) {
    const includeStaff = input.include_staff ?? false;
    const plan = await ctx.step(
      "plan",
      async () => {
        const rows = await readSyncPlan(ctx, { includeStaff });
        const counts = countSync(rows);
        const items = rows.filter(needsApply).map((row) => ({
          key: row.userId,
          label: `<@${row.userId}>`,
          nickname: row.planned ?? "",
          tooLong: row.action === "failed",
        }));
        return { items, counts };
      },
      { label: "Plan", result: planResult },
    );
    if (plan.items.length > 0) {
      const summary = await ctx.forEachItem(
        "members",
        plan.items,
        async (item) => {
          if (item.tooLong) throw new NicknameTooLong(item.nickname);
          await writeNickname(ctx, item, { reason: SYNC_REASON, includeStaff });
        },
        { label: "Nicknames" },
      );
      const failed = new Set(summary.problems.map((problem) => problem.key));
      const written = plan.items.filter((item) => !failed.has(item.key));
      await ctx.step(
        "confirm",
        () =>
          confirmNicknames(ctx, written, { reason: SYNC_REASON, includeStaff }),
        {
          label: "Confirm (if not done, run the sync again)",
          required: false,
          remedy: "Run the sync again; it only changes what is still wrong.",
        },
      );
    }
    return syncFinished(plan.counts);
  },
});

export const nicknameActions = [setNickname, syncMemberNickname, syncNicknames];
