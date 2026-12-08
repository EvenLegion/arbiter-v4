import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { reconcileBadge } from "../badges/reconcile.ts";
import { ensureUsers } from "../members/store.ts";
import { baseNicknameFor } from "../members/policy.ts";
import { checkGive } from "./policy.ts";
import { giveLookup, meritTotals, saveAwards } from "./store.ts";
import { awardDm, givenHeadline } from "./view.ts";

export const BADGE_ROUNDS = 3;

async function settleBadge(ctx: ActionContext, memberId: string) {
  for (let round = 0; round < BADGE_ROUNDS; round += 1) {
    const member = await ctx.discord.fetchMember(memberId);
    if (member === null) throw new DiscordError("unknown_member");
    const totals = await meritTotals(ctx.db, [memberId]);
    const outcome = await reconcileBadge(
      ctx,
      member,
      totals.get(memberId) ?? 0,
    );
    if (outcome.kind !== "change") return;
  }
  throw new Error(
    `Badge roles of ${memberId} still changed after ${BADGE_ROUNDS} rounds`,
  );
}

export const giveInput = z.object({
  member: z.string().regex(/^\d{17,20}$/),
  type: z.string().max(100),
  reason: z.string().max(100).optional(),
  event: z.number().int().positive().optional(),
});

const given = z.object({
  awarderName: z.string(),
  typeName: z.string(),
  points: z.number().int(),
  reason: z.string().nullable(),
  eventName: z.string().nullable(),
  total: z.number().int(),
});

export const giveMerit = defineAction({
  kind: "merit.give",
  input: giveInput,
  async run(ctx, input) {
    const actorId = ctx.action.actorDiscordUserId;
    const [actor, target] = await Promise.all([
      actorId === null ? null : ctx.discord.getMember(actorId),
      ctx.discord.getMember(input.member),
    ]);
    const award = await ctx.commit(
      "save",
      async (tx) => {
        const members = [actor, target].filter((m) => m !== null);
        const users = await ensureUsers(
          tx,
          members.toSorted((a, b) => a.userId.localeCompare(b.userId)),
        );
        const found = await giveLookup(tx, {
          code: input.type,
          eventId: input.event,
          memberId: input.member,
        });
        const check = checkGive({
          actor,
          target,
          ...found,
          now: ctx.clock.now(),
        });
        if (check.refusal !== null) throw new UserError(check.refusal);
        const reason = input.reason?.trim() || null;
        const id = (discordUserId: string) => {
          const row = users.find((u) => u.discordUserId === discordUserId);
          if (row === undefined) throw new Error(`No user ${discordUserId}`);
          return row.id;
        };
        await saveAwards(tx, [
          {
            userId: id(check.target.userId),
            awardedByUserId: id(check.actor.userId),
            meritTypeId: check.type.id,
            reason,
            eventSessionId: check.event?.id ?? null,
            points: check.type.meritAmount,
            source: "MANUAL",
            retryKey: `manual:${ctx.action.id}`,
          },
        ]);
        return {
          awarderName: baseNicknameFor(check.actor),
          typeName: check.type.name,
          points: check.type.meritAmount,
          reason,
          eventName: check.event?.name ?? null,
          total: found.total + check.type.meritAmount,
        };
      },
      { label: "Award", result: given },
    );
    await ctx.step("badge", () => settleBadge(ctx, input.member), {
      label: "Badge role",
      required: false,
    });
    await ctx.step(
      "dm",
      () =>
        ctx.discord.sendDm(
          input.member,
          awardDm(award, ctx.config.badges.emojiIds),
          { nonce: `${ctx.action.id}:dm` },
        ),
      { label: "DM", mode: "once", required: false },
    );
    return givenHeadline(award, input.member);
  },
});
