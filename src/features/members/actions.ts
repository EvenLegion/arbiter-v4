import { randomUUID } from "node:crypto";
import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import type { MemberEvent } from "../../discord/interactions.ts";
import { DiscordError, type Member } from "../../discord/port.ts";
import { BADGE_REASONS, settleBadge } from "../badges/reconcile.ts";
import { heldDivisionRoles } from "../divisions/policy.ts";
import { reconcileDivisions } from "../divisions/reconcile.ts";
import { meritTotals } from "../merits/store.ts";
import { NicknameTooLong } from "../nicknames/policy.ts";
import {
  settleNickname,
  type NicknameOutcome,
} from "../nicknames/reconcile.ts";
import type { EchoFilter } from "./echo.ts";
import { reconcilesFor } from "./policy.ts";
import { ensureUsers, isMergedAccount } from "./store.ts";
import { badgeRemedy } from "../merits/view.ts";
import { nicknameRemedy } from "../nicknames/view.ts";
import { welcomeMessage } from "./view.ts";

export const profile = z.object({
  userId: z.string(),
  username: z.string(),
  globalName: z.string().nullable(),
  nickname: z.string().nullable(),
  avatarUrl: z.string(),
});

const restoreBadge = (
  ctx: ActionContext,
  userId: string,
  reason: string,
  first?: Member,
) =>
  settleBadge(
    ctx,
    userId,
    async (id) => {
      const totals = await meritTotals(ctx.db, [id]);
      return totals.get(id) ?? 0;
    },
    reason,
    first,
  );

export const memberJoined = defineAction({
  kind: "member.joined",
  priority: "background",
  input: z.object({
    member: profile,
    guildName: z.string(),
    isBot: z.boolean().optional(),
  }),
  describe: ({ member }) => `A member joining: <@${member.userId}>`,
  async run(ctx, { member, guildName, isBot }) {
    await ctx.commit(
      "user",
      async (tx) => {
        await ensureUsers(tx, [member]);
      },
      { label: "Member saved" },
    );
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
      {
        label: "Welcome message",
        mode: "once",
        required: false,
        remedy: `Check <#${ctx.config.channels.welcome}>; if it is not there, welcome them yourself. I will not send it again.`,
      },
    );
    const divisions =
      isBot === true ? undefined : await settleDivisions(ctx, member.userId);
    const fresh = divisions?.kind === "settled" ? divisions.member : undefined;
    await ctx.step(
      "badge",
      () => restoreBadge(ctx, member.userId, BADGE_REASONS.rejoin, fresh),
      {
        label: "Badge role",
        required: false,
        remedy: badgeRemedy(member.userId),
      },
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

const memberRead = profile
  .extend({
    roleIds: z.array(z.string()).readonly(),
    isBot: z.boolean(),
    isOwner: z.boolean(),
  })
  .nullable();

export async function settleDivisions(ctx: ActionContext, userId: string) {
  const divisions = ctx.divisions.list();
  const total = { added: 0, removed: 0 };
  let fresh: Member | undefined;
  const read = async (round: number) => {
    let fetched = false;
    const member = await ctx.step(
      round === 1 ? "member" : `member:${round}`,
      async () => {
        fetched = true;
        return ctx.discord.fetchMember(userId);
      },
      { label: "Member read", result: memberRead },
    );
    fresh = fetched && member !== null ? member : undefined;
    return member;
  };
  let member = await read(1);
  for (let round = 1, written = 0; member !== null; round += 1) {
    const snapshot = member;
    let wrote = false;
    const outcome = await ctx.commit(
      round === 1 ? "divisions" : `divisions:${round}`,
      async (tx) => {
        wrote = true;
        const plan = await reconcileDivisions(tx, divisions, [snapshot]);
        return {
          added: plan.add.length,
          removed: plan.remove.length,
          merged: plan.merged.length > 0,
          roles: heldDivisionRoles(divisions, snapshot.roleIds),
        };
      },
      { label: "Divisions", result: reconciled },
    );
    if (outcome.merged) return { kind: "merged" } as const;
    total.added += outcome.added;
    total.removed += outcome.removed;
    const settled = { kind: "settled", ...total, member: fresh } as const;
    if (outcome.added + outcome.removed === 0) return settled;
    member = await read(round + 1);
    if (member === null) break;
    const now = heldDivisionRoles(divisions, member.roleIds);
    if (now.join() === outcome.roles.join()) {
      return { ...settled, member: fresh };
    }
    if (wrote) written += 1;
    if (written === DIVISION_ROUNDS) {
      throw new DiscordError(
        "unavailable",
        `Division roles of ${userId} still changed after ${DIVISION_ROUNDS} rounds`,
      );
    }
  }
  return { kind: "left" } as const;
}

export async function nicknameStep(
  ctx: ActionContext,
  userId: string,
  options: { includeStaff: boolean; reason: string; byMember?: boolean },
  first?: Member,
): Promise<{ outcome?: NicknameOutcome; tooLong?: string }> {
  const result: { outcome?: NicknameOutcome; tooLong?: string } = {};
  await ctx.step(
    "nickname",
    async () => {
      try {
        result.outcome = await settleNickname(ctx, userId, options, first);
        return result.outcome;
      } catch (error) {
        if (!(error instanceof NicknameTooLong)) throw error;
        result.tooLong = error.message;
        throw new DiscordError("invalid", error.message, { cause: error });
      }
    },
    {
      label: "Nickname",
      required: false,
      remedy: nicknameRemedy(userId, options.includeStaff, options.byMember),
    },
  );
  return result;
}

export const memberRolesChanged = defineAction({
  kind: "member.roles-changed",
  priority: "background",
  input: z.object({
    userId: z.string(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
  }),
  describe: ({ userId }) => `A role change on <@${userId}>`,
  async run(ctx, input) {
    const { userId } = input;
    const replaced = `<@${userId}> is a replaced account, so its divisions, nickname and badge were left alone.`;
    const badge = (first?: Member) =>
      ctx.step(
        "badge",
        () => restoreBadge(ctx, userId, BADGE_REASONS.roleChange, first),
        {
          label: "Badge role",
          required: false,
          remedy: badgeRemedy(userId),
        },
      );
    const scope = reconcilesFor(ctx.divisions.list(), input);
    if (scope !== "full") {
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
    const { tooLong } = await nicknameStep(
      ctx,
      userId,
      { includeStaff: false, reason: "Guild member update nickname sync" },
      divisions.member,
    );
    await badge(divisions.member);
    const summary = `Reconciled <@${userId}>: ${divisions.added} division(s) added, ${divisions.removed} removed.`;
    return tooLong === undefined ? summary : `${summary} ${tooLong}`;
  },
});

export const memberActions = [memberJoined, memberRolesChanged];

export function memberEventAction(
  event: MemberEvent,
  echoes: EchoFilter,
): { kind: string; input: unknown; dedupeKey: string } | null {
  if (event.type === "memberJoined") {
    const { userId, username, globalName, nickname, avatarUrl } = event.member;
    return {
      kind: memberJoined.kind,
      input: {
        member: { userId, username, globalName, nickname, avatarUrl },
        guildName: event.guildName,
        isBot: event.member.isBot,
      },
      dedupeKey:
        event.joinedAt === null
          ? `join:${randomUUID()}`
          : `join:${userId}:${event.joinedAt.getTime()}`,
    };
  }
  if (event.member.isBot) return null;
  const change = {
    userId: event.member.userId,
    added: [...event.added],
    removed: [...event.removed],
  };
  if (event.unknownBefore === true) {
    echoes.forget(change.userId);
    const input = { userId: change.userId, added: [], removed: [] };
    const dedupeKey = `roles:${randomUUID()}`;
    return { kind: memberRolesChanged.kind, input, dedupeKey };
  }
  if (echoes.isEcho(change)) return null;
  const dedupeKey = `roles:${randomUUID()}`;
  return { kind: memberRolesChanged.kind, input: change, dedupeKey };
}
