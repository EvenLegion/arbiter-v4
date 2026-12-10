import { setupProblem } from "../../actions/setup.ts";
import { z } from "zod";
import { applyAndConfirm } from "../../actions/reconcile.ts";
import { ItemWarning } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { discordReason } from "../../discord/replies.ts";
import {
  BADGE_REASONS,
  reconcileBadge,
  settleBadges,
} from "../badges/reconcile.ts";
import { badgeEarnedText } from "../badges/view.ts";
import { actorOf, button } from "../events/actions.ts";
import { ensureUsers } from "../members/store.ts";
import { meritTotals } from "../merits/store.ts";
import { tierFor } from "../rank/policy.ts";
import { finalizeReview } from "./finalize-store.ts";
import { planAwarded, type AwardedMember } from "./policy.ts";
import { reviewState } from "./store.ts";
import { REVIEW_CONTROLS } from "./controls.ts";
import { reviewThread } from "./thread.ts";
import {
  BADGES_NOT_SENT,
  finalizedHeadline,
  finalizeRefused,
  hostMeritLine,
  noFinalizer,
  NO_HOST_MERIT,
  submittedLine,
} from "./view.ts";

const finalized = z.object({
  name: z.string(),
  awarded: z.array(
    z.object({
      discordUserId: z.string(),
      points: z.number().int(),
      before: z.number().int().optional(),
    }),
  ),
});

const plannedMember = z.object({
  key: z.string(),
  label: z.string(),
  total: z.number(),
});

const planned = z.object({
  badges: z.array(
    plannedMember.extend({ roleIds: z.array(z.string()), left: z.boolean() }),
  ),
  dms: z.array(plannedMember),
});

const RANK_SYNC =
  "Run `/staff rank sync apply:True` to set any badge roles still missing.";

const LEFT = `${discordReason("unknown_member")} Their award stands.`;

async function settleAwarded(
  ctx: ActionContext,
  awarded: readonly AwardedMember[],
): Promise<boolean> {
  const plan = await ctx.step(
    "plan",
    async () => {
      const [members, totals] = await Promise.all([
        ctx.discord.listMembers(),
        meritTotals(
          ctx.db,
          awarded.map((member) => member.discordUserId),
        ),
      ]);
      return planAwarded(ctx.config.badges, awarded, members, totals);
    },
    {
      label: "Member read for badge roles and DMs",
      result: planned,
      required: false,
      remedy: RANK_SYNC,
    },
  );
  if (plan === undefined) return false;
  const gone = new Set<string>();
  const { applied } = await applyAndConfirm(ctx, plan.badges, {
    apply: {
      name: "badges",
      label: "Badge roles",
      required: false,
      remedy: RANK_SYNC,
      one: async (item) => {
        if (item.left) throw new ItemWarning(LEFT);
        const member = { userId: item.key, roleIds: item.roleIds };
        try {
          await reconcileBadge(
            ctx,
            { ...member, isBot: false },
            item.total,
            BADGE_REASONS.eventReview,
          );
        } catch (error) {
          if (
            error instanceof DiscordError &&
            error.kind === "unknown_member"
          ) {
            throw new ItemWarning(LEFT);
          }
          throw error;
        }
      },
    },
    confirm: {
      stored: "fan-out",
      name: "confirm",
      label: "Confirm badge roles",
      remedy: RANK_SYNC,
      batch: (userIds) =>
        settleBadges(
          ctx,
          userIds,
          (ids) => meritTotals(ctx.db, ids),
          BADGE_REASONS.eventReview,
        ),
    },
    skipConfirm: (item) => item.left,
  });
  for (const problem of applied?.problems ?? []) {
    if (problem.note === LEFT) gone.add(problem.key);
  }
  const dms = plan.dms.filter((item) => !gone.has(item.key));
  if (dms.length === 0) return true;
  const emojis = ctx.config.badges.emojiIds;
  await ctx.forEachItem(
    "dms",
    dms,
    async (item) => {
      const earned = tierFor(item.total);
      if (earned === null) return;
      await ctx.discord.sendDm(
        item.key,
        { content: badgeEarnedText(earned, item.total, emojis) },
        { nonce: `${ctx.action.id}:${BigInt(item.key).toString(36)}` },
      );
    },
    {
      label: "Promotion DMs",
      mode: "once",
      required: false,
      remedy:
        "Tell those members by hand if they need to know. I will not send them again.",
    },
  );
  return true;
}

export const eventFinalize = defineAction({
  kind: "event.finalize",
  input: button,
  bulk: true,
  singletonKey: ({ args }) => `finalize:${args[0] ?? ""}`,
  async run(ctx, input) {
    const [eventId, mode] = REVIEW_CONTROLS.submit.read(input.args);
    const actorId = actorOf(ctx);
    const actor = await ctx.discord.getMember(actorId);
    const result = await ctx.commit(
      "finalize",
      async (tx) => {
        const [finalizer] =
          actor === null ? [] : await ensureUsers(tx, [actor]);
        if (finalizer === undefined) throw noFinalizer();
        const done = await finalizeReview(tx, {
          eventId,
          withMerits: mode === "with",
          finalizerUserId: finalizer.id,
          now: ctx.clock.now(),
        });
        if (done === undefined) {
          throw finalizeRefused(await reviewState(tx, eventId));
        }
        if (mode === "with" && !done.hosted) {
          throw setupProblem(ctx.incidents, NO_HOST_MERIT);
        }
        return done;
      },
      {
        label:
          mode === "with"
            ? "Review finalized and merits saved"
            : "Review finalized",
        result: finalized,
      },
    );
    const thread = reviewThread(ctx, eventId);
    await thread.summary();
    await thread.post("timeline", submittedLine(result.name, actorId, mode));
    if (mode === "with") {
      await thread.post("host", (view) =>
        hostMeritLine(view.hostDiscordUserId),
      );
    }
    await thread.review("finalized");
    const settled =
      result.awarded.length === 0 || (await settleAwarded(ctx, result.awarded));
    const headline = finalizedHeadline(
      result.name,
      mode,
      result.awarded.length,
    );
    return settled ? headline : `${headline} ${BADGES_NOT_SENT}`;
  },
});
