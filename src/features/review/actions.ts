import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { settleMessages, type Placement } from "../events/messages.ts";
import { pendingActionId } from "../events/policy.ts";
import { loadReview, markReviewReady, type ReviewView } from "./store.ts";
import { reviewFooter, reviewView } from "./view.ts";

function placeReview(review: ReviewView): Placement[] {
  if (pendingActionId(review.threadId) !== null) return [];
  const stored = review.stored ?? undefined;
  const target = {
    eventId: review.id,
    kind: "REVIEW" as const,
    channelId: review.threadId,
    footer: reviewFooter(review.id),
  };
  return [{ target, stored, message: reviewView(review) }];
}

export async function syncReview(
  ctx: Pick<ActionContext, "db" | "discord" | "action">,
  eventId: number,
): Promise<void> {
  const read = async () => {
    const review = await loadReview(ctx.db, eventId);
    if (review === undefined)
      throw new Error(`Event ${eventId} does not exist`);
    return review;
  };
  await settleMessages(ctx, eventId, read, placeReview);
}

export const reviewReady = defineAction({
  kind: "review.ready",
  input: z.object({ eventId: z.number().int() }),
  priority: "background",
  singletonKey: ({ eventId }) => `review-ready:${eventId}`,
  async run(ctx, { eventId }) {
    await ctx.commit(
      "ready",
      (tx) => markReviewReady(tx, eventId, ctx.clock.now()),
      { label: "Default decisions saved and review ready" },
    );
    await ctx.step("review", () => syncReview(ctx, eventId), {
      label: "Review message posted",
    });
  },
});
