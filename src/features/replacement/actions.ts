import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { BADGE_REASONS, settleBadge } from "../badges/reconcile.ts";
import { profile, settleDivisions } from "../members/actions.ts";
import { GaveUp, NOTHING_MORE } from "../../actions/errors.ts";
import { badgeRemedy } from "../merits/view.ts";
import { nicknameRemedy } from "../nicknames/view.ts";
import { isMergedAccount } from "../members/store.ts";
import { meritTotals } from "../merits/store.ts";
import { NicknameTooLong } from "../nicknames/policy.ts";
import { settleNickname } from "../nicknames/reconcile.ts";
import { REPLACEMENT_CONTROLS } from "./controls.ts";
import { rolesToCopy } from "./policy.ts";
import {
  membershipRoleIds,
  replaceWithNewAccount,
  type ReplacementPair,
} from "./store.ts";
import { capabilityRoleIds } from "../divisions/policy.ts";
import { newReplacedSince, replacedText } from "./view.ts";

const ROLE_COPY_REMEDY =
  "Give that role to the new account by hand. While the old account is still in the server, running `/staff member migrate` again with the same accounts also copies it.";

const counts = z.object({
  nameChanges: z.number(),
  awards: z.number(),
  events: z.number(),
  eventChannels: z.number(),
  memberships: z.number(),
  attendance: z.number(),
  decisions: z.number(),
});

const replacement = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("replaced"),
    counts,
    copiedNickname: z.string().nullable(),
  }),
  z.object({ kind: z.literal("already_replaced"), counts }),
]);

const accounts = z.object({
  newMember: profile.nullable(),
  oldPresent: z.boolean(),
  copy: z.array(z.object({ id: z.string(), name: z.string() })),
});

async function readAccounts(ctx: ActionContext, pair: ReplacementPair) {
  const [old, next, roles, memberships] = await Promise.all([
    ctx.discord.fetchMember(pair.oldDiscordUserId),
    ctx.discord.fetchMember(pair.newDiscordUserId),
    ctx.discord.listRoles(),
    membershipRoleIds(
      ctx.db,
      pair.oldDiscordUserId,
      capabilityRoleIds(ctx.divisions.list()),
    ),
  ]);
  const plan = rolesToCopy({
    oldRoleIds: old?.roleIds ?? memberships,
    newRoleIds: next?.roleIds ?? [],
    roles,
    badges: ctx.config.badges,
    guildId: ctx.config.guildId,
  });
  return {
    newMember:
      next === null
        ? null
        : {
            userId: next.userId,
            username: next.username,
            globalName: next.globalName,
            nickname: next.nickname,
            avatarUrl: next.avatarUrl,
          },
    oldPresent: old !== null,
    copy: next === null ? [] : plan.copy.map(({ id, name }) => ({ id, name })),
  };
}

const totalOf = (ctx: ActionContext) => async (userId: string) => {
  const totals = await meritTotals(ctx.db, [userId]);
  return totals.get(userId) ?? 0;
};

async function settleNewAccount(
  ctx: ActionContext,
  userId: string,
  badgeReason: string,
) {
  const divisions = await settleDivisions(ctx, userId);
  if (divisions.kind !== "settled") return;
  await ctx.step(
    "nickname",
    async () => {
      try {
        const reason = "Staff user migration nickname sync";
        const options = { includeStaff: true, reason };
        return await settleNickname(ctx, userId, options, divisions.member);
      } catch (error) {
        if (!(error instanceof NicknameTooLong)) throw error;
        throw new DiscordError("invalid", error.message, { cause: error });
      }
    },
    {
      label: "Nickname",
      required: false,
      remedy: nicknameRemedy(userId, true),
    },
  );
  await ctx.step(
    "badge",
    () => settleBadge(ctx, userId, totalOf(ctx), badgeReason, divisions.member),
    {
      label: "Badge role (new account)",
      required: false,
      remedy: badgeRemedy(userId),
    },
  );
}

export const replaceMember = defineAction({
  kind: "member.replace",
  priority: "interactive",
  input: z.object({
    args: REPLACEMENT_CONTROLS.confirm.args,
    messageId: z.string(),
  }),
  async run(ctx, { args: [oldId, newId] }) {
    const pair = { oldDiscordUserId: oldId, newDiscordUserId: newId };
    const read = await ctx.step("accounts", () => readAccounts(ctx, pair), {
      label: "Accounts read",
      result: accounts,
    });
    const result = await ctx.commit(
      "replace",
      (tx) => replaceWithNewAccount(tx, pair, read.newMember, ctx.clock.now()),
      { label: "History moved", result: replacement },
    );
    const replacedSince = await isMergedAccount(ctx.db, newId);
    const reason = `Copied role from old account via /staff member migrate (${oldId} -> ${newId})`;
    const badgeReason = BADGE_REASONS.migrate(oldId, newId);
    for (const role of replacedSince ? [] : read.copy) {
      await ctx.step(
        `role:${role.id}`,
        () => ctx.discord.addRole(newId, role.id, reason),
        {
          label: `Role ${role.name}`,
          required: false,
          remedy: ROLE_COPY_REMEDY,
        },
      );
    }
    if (read.newMember !== null && !replacedSince) {
      await settleNewAccount(ctx, newId, badgeReason);
    }
    if (read.oldPresent) {
      await ctx.step(
        "badge:old",
        () => settleBadge(ctx, oldId, totalOf(ctx), badgeReason),
        {
          label: "Badge role (old account)",
          required: false,
          remedy: badgeRemedy(oldId),
        },
      );
    }
    if (replacedSince) throw new GaveUp(...newReplacedSince(newId));
    const text = replacedText(pair, result, read.copy);
    const token = ctx.action.replyToken;
    await ctx.step(
      "preview",
      () => {
        if (token === null) return Promise.resolve();
        return ctx.discord.editReply(token, { content: text, components: [] });
      },
      {
        label: "Result shown on the preview",
        required: false,
        remedy: NOTHING_MORE,
      },
    );
    return text;
  },
});
