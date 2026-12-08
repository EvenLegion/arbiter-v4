import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { NO_LONGER_ACTIVE } from "../../discord/replies.ts";
import { button } from "../events/actions.ts";
import { settleMessages, type Placement } from "../events/messages.ts";
import { pendingActionId } from "../events/policy.ts";
import {
  loadReview,
  markReviewReady,
  reviewState,
  setDecision,
  type ReviewView,
} from "./store.ts";
import {
  decisionRefused,
  REVIEW_REMEDY,
  NOT_IMPORTED,
  notImported,
  reviewFooter,
  reviewView,
} from "./view.ts";

function placeReview(review: ReviewView, intervalSeconds: number): Placement[] {
  if (pendingActionId(review.threadId) !== null) return [];
  const stored = review.stored ?? undefined;
  const target = {
    eventId: review.id,
    kind: "REVIEW" as const,
    channelId: review.threadId,
    footer: reviewFooter(review.id),
  };
  const message = reviewView(review, intervalSeconds);
  return [{ target, stored, message }];
}

export async function syncReview(
  ctx: Pick<ActionContext, "db" | "discord" | "action" | "config">,
  eventId: number,
  page = 1,
  first?: ReviewView,
): Promise<void> {
  const read = async () => {
    const review = await loadReview(ctx.db, eventId, page);
    if (review === undefined)
      throw new Error(`Event ${eventId} does not exist`);
    return review;
  };
  const interval = ctx.config.events.trackingIntervalSeconds;
  const place = (review: ReviewView) => placeReview(review, interval);
  await settleMessages(ctx, eventId, read, place, first);
}

export const reviewReady = defineAction({
  kind: "review.ready",
  input: z.object({ eventId: z.number().int() }),
  priority: "background",
  singletonKey: ({ eventId }) => `review-ready:${eventId}`,
  describe: ({ eventId }) => `An event ending: event ${eventId}`,
  async run(ctx, { eventId }) {
    await ctx.commit(
      "ready",
      (tx) => markReviewReady(tx, eventId, ctx.clock.now()),
      { label: "Default decisions saved and review ready" },
    );
    await ctx.step(
      "review",
      async () => {
        const review = await loadReview(ctx.db, eventId);
        if (review !== undefined && notImported(review)) {
          ctx.log.error({ eventId }, NOT_IMPORTED);
        }
        await syncReview(ctx, eventId, 1, review);
      },
      { label: "Review message posted" },
    );
  },
});

const decisionArgs = z.tuple([
  z.coerce.number().int(),
  z.string().min(1),
  z.enum(["MERIT", "NO_MERIT"]),
  z.coerce.number().int(),
]);

export const reviewDecide = defineAction({
  kind: "review.decide",
  input: button,
  async run(ctx, input) {
    const parsed = decisionArgs.safeParse(input.args);
    if (!parsed.success) throw new UserError(NO_LONGER_ACTIVE);
    const [eventId, targetUserId, decision, page] = parsed.data;
    let first: ReviewView | undefined;
    await ctx.commit(
      "decide",
      async (tx) => {
        const now = ctx.clock.now();
        const change = { eventId, targetUserId, decision, page, now };
        first = await setDecision(tx, change);
        if (first === undefined) {
          throw decisionRefused(await reviewState(tx, eventId));
        }
      },
      { label: "Decision saved" },
    );
    await ctx.step("review", () => syncReview(ctx, eventId, page, first), {
      label: "Review message updated",
      required: false,
      remedy: REVIEW_REMEDY(eventId),
    });
  },
});
