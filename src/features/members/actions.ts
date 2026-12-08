import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import type { MemberEvent } from "../../discord/interactions.ts";
import { reconcileBadge } from "../badges/reconcile.ts";
import { heldDivisionRoles } from "../divisions/policy.ts";
import { reconcileDivisions } from "../divisions/reconcile.ts";
import { meritTotals } from "../merits/store.ts";
import { reconcileNickname } from "../nicknames/reconcile.ts";
import type { EchoFilter } from "./echo.ts";
import { reconcilesFor } from "./policy.ts";
import { ensureUsers, isMergedAccount } from "./store.ts";
import { welcomeMessage } from "./view.ts";

const profile = z.object({
  userId: z.string(),
  username: z.string(),
  globalName: z.string().nullable(),
  nickname: z.string().nullable(),
  avatarUrl: z.string(),
});

async function restoreBadge(ctx: ActionContext, userId: string) {
  const member = await ctx.discord.getMember(userId);
  if (member === null) return { kind: "missing" };
  const total = (await meritTotals(ctx.db, [userId])).get(userId) ?? 0;
  return reconcileBadge(ctx, member, total);
}

export const memberJoined = defineAction({
  kind: "member.joined",
  priority: "background",
  input: z.object({ member: profile, guildName: z.string() }),
  async run(ctx, { member, guildName }) {
    await ctx.commit(
      "user",
      async (tx) => {
        await ensureUsers(tx, [member]);
      },
      { label: "Member saved" },
    );
    await ctx.step("badge", () => restoreBadge(ctx, member.userId), {
      label: "Badge role",
      required: false,
    });
    const message = welcomeMessage({
      guildName,
      userId: member.userId,
      avatarUrl: member.avatarUrl,
      channels: ctx.config.channels,
      at: ctx.clock.now(),
    });
    await ctx.step(
      "welcome",
      () =>
        ctx.discord.sendMessage(ctx.config.channels.welcome, message, {
          nonce: `${ctx.action.id}:welcome`,
        }),
      { label: "Welcome message", mode: "once", required: false },
    );
    return `Welcomed <@${member.userId}>.`;
  },
});

const DIVISION_ROUNDS = 3;

const reconciled = z.object({
  added: z.number(),
  removed: z.number(),
  merged: z.boolean(),
  roles: z.array(z.string()),
});

async function settleDivisions(ctx: ActionContext, userId: string) {
  const divisions = ctx.divisions.list();
  const total = { added: 0, removed: 0 };
  for (let round = 1, written = 0; ; round += 1) {
    const member = await ctx.discord.getMember(userId);
    if (member === null) return { kind: "left" } as const;
    let wrote = false;
    const outcome = await ctx.commit(
      round === 1 ? "divisions" : `divisions:${round}`,
      async (tx) => {
        wrote = true;
        const plan = await reconcileDivisions(tx, divisions, [member]);
        return {
          added: plan.add.length,
          removed: plan.remove.length,
          merged: plan.merged.length > 0,
          roles: heldDivisionRoles(divisions, member.roleIds),
        };
      },
      { label: "Divisions", result: reconciled },
    );
    if (outcome.merged) return { kind: "merged" } as const;
    total.added += outcome.added;
    total.removed += outcome.removed;
    const settled = { kind: "settled", ...total } as const;
    if (outcome.added + outcome.removed === 0) return settled;
    if (!wrote) continue;
    const after = await ctx.discord.getMember(userId);
    if (after === null) return { kind: "left" } as const;
    const now = heldDivisionRoles(divisions, after.roleIds);
    if (now.join() === outcome.roles.join()) return settled;
    written += 1;
    if (written === DIVISION_ROUNDS) {
      throw new Error(
        `Division roles of ${userId} still changed after ${DIVISION_ROUNDS} rounds`,
      );
    }
  }
}

export const memberRolesChanged = defineAction({
  kind: "member.roles-changed",
  priority: "background",
  input: z.object({
    userId: z.string(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
  }),
  async run(ctx, input) {
    const { userId } = input;
    const replaced = `<@${userId}> is a replaced account, so its divisions, nickname and badge were left alone.`;
    const badge = () =>
      ctx.step("badge", () => restoreBadge(ctx, userId), {
        label: "Badge role",
        required: false,
      });
    if (reconcilesFor(ctx.config.badges, input) === "badge") {
      if (await isMergedAccount(ctx.db, userId)) return replaced;
      await badge();
      return `Checked <@${userId}>'s badge role.`;
    }
    const divisions = await settleDivisions(ctx, userId);
    if (divisions.kind === "left") {
      return `<@${userId}> has left; nothing more changed.`;
    }
    if (divisions.kind === "merged") {
      ctx.log.warn({ userId }, "Replaced account; divisions not reconciled");
      return replaced;
    }
    await ctx.step(
      "nickname",
      () =>
        reconcileNickname(ctx, userId, {
          includeStaff: false,
          reason: "Guild member update nickname sync",
        }),
      { label: "Nickname", required: false },
    );
    await badge();
    return `Reconciled <@${userId}>: ${divisions.added} division(s) added, ${divisions.removed} removed.`;
  },
});

export const memberActions = [memberJoined, memberRolesChanged];

export function memberEventAction(
  event: MemberEvent,
  echoes: EchoFilter,
): { kind: string; input: unknown; dedupeKey: string | null } | null {
  if (event.type === "memberJoined") {
    const { userId, username, globalName, nickname, avatarUrl } = event.member;
    return {
      kind: memberJoined.kind,
      input: {
        member: { userId, username, globalName, nickname, avatarUrl },
        guildName: event.guildName,
      },
      dedupeKey:
        event.joinedAt === null
          ? null
          : `join:${userId}:${event.joinedAt.getTime()}`,
    };
  }
  if (event.member.isBot) return null;
  const change = {
    userId: event.member.userId,
    added: [...event.added],
    removed: [...event.removed],
  };
  if (echoes.isEcho(change)) return null;
  return { kind: memberRolesChanged.kind, input: change, dedupeKey: null };
}
