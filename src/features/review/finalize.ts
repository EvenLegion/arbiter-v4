import { z } from "zod";
import { ItemWarning, UserError } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { discordReason, NO_LONGER_ACTIVE } from "../../discord/replies.ts";
import {
  CONFIRM_BATCH,
  confirmBatches,
  reconcileBadge,
  settleBadges,
} from "../badges/reconcile.ts";
import { badgeEarnedText } from "../badges/view.ts";
import { actorOf, button } from "../events/actions.ts";
import { load, postTimeline, syncEventMessages } from "../events/messages.ts";
import type { EventView } from "../events/store.ts";
import {
  summaryRemedy,
  THREAD_REMEDY,
  TIMELINE_REMEDY,
} from "../events/view.ts";
import { ensureUsers } from "../members/store.ts";
import { meritTotals } from "../merits/store.ts";
import { tierFor } from "../rank/policy.ts";
import { syncReview } from "./actions.ts";
import { finalizeReview } from "./finalize-store.ts";
import { planAwarded, type AwardedMember } from "./policy.ts";
import { reviewState } from "./store.ts";
import {
  BADGES_NOT_SENT,
  FINALIZED_REVIEW_REMEDY,
  finalizedHeadline,
  finalizeRefused,
  hostMeritLine,
  noFinalizer,
  NO_HOST_MERIT,
  submittedLine,
} from "./view.ts";

const submitArgs = z.tuple([
  z.coerce.number().int(),
  z.enum(["with", "without"]),
]);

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

async function postHostLine(
  ctx: ActionContext,
  eventId: number,
  known: EventView | undefined,
): Promise<void> {
  const view = known ?? (await load(ctx, eventId));
  if (view.threadId === null) return;
  await ctx.discord.sendMessage(
    view.threadId,
    hostMeritLine(view.hostDiscordUserId),
    { nonce: `${ctx.action.id}:hm` },
  );
}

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
  if (plan.badges.length > 0) {
    const summary = await ctx.forEachItem(
      "badges",
      plan.badges,
      async (item) => {
        if (item.left) throw new ItemWarning(LEFT);
        const member = { userId: item.key, roleIds: item.roleIds };
        try {
          await reconcileBadge(ctx, { ...member, isBot: false }, item.total);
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
      { label: "Badge roles", required: false, remedy: RANK_SYNC },
    );
    const problems = new Set(summary.problems.map((problem) => problem.key));
    for (const problem of summary.problems) {
      if (problem.note === LEFT) gone.add(problem.key);
    }
    const changed = plan.badges.flatMap((item) =>
      item.left || problems.has(item.key) ? [] : [item.key],
    );
    if (changed.length > 0) {
      await ctx.forEachItem(
        "confirm",
        confirmBatches(changed),
        (batch) =>
          settleBadges(ctx, batch.userIds, (ids) => meritTotals(ctx.db, ids)),
        {
          label: `Confirm badge roles (batches of ${CONFIRM_BATCH})`,
          required: false,
          remedy: RANK_SYNC,
        },
      );
    }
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
    const parsed = submitArgs.safeParse(input.args);
    if (!parsed.success) throw new UserError(NO_LONGER_ACTIVE);
    const [eventId, mode] = parsed.data;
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
          throw new UserError(
            NO_HOST_MERIT,
            "Ask the bot's owner to add it, then press the button again.",
          );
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
    let view: EventView | undefined;
    await ctx.step(
      "summary",
      async () => {
        view = await syncEventMessages(ctx, eventId);
      },
      {
        label: "Summary updated",
        required: false,
        remedy: summaryRemedy(eventId),
      },
    );
    await ctx.step(
      "timeline",
      () =>
        postTimeline(
          ctx,
          eventId,
          submittedLine(result.name, actorId, mode),
          view,
        ),
      {
        label: "Timeline line posted",
        mode: "once",
        required: false,
        remedy: TIMELINE_REMEDY,
      },
    );
    if (mode === "with") {
      await ctx.step("host", () => postHostLine(ctx, eventId, view), {
        label: "Host line posted",
        mode: "once",
        required: false,
        remedy: THREAD_REMEDY,
      });
    }
    await ctx.step("review", () => syncReview(ctx, eventId), {
      label: "Review message updated",
      required: false,
      remedy: FINALIZED_REVIEW_REMEDY,
    });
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
