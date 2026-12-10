import { z } from "zod";
import { defineAction } from "../../actions/steps.ts";
import { button } from "../events/actions.ts";
import {
  markReviewReady,
  reviewState,
  setDecision,
  type ReviewView,
} from "./store.ts";
import { REVIEW_CONTROLS } from "./controls.ts";
import { reviewThread } from "./thread.ts";
import { decisionRefused } from "./view.ts";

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
    await reviewThread(ctx, eventId).review("ready");
  },
});

export const reviewDecide = defineAction({
  kind: "review.decide",
  input: button,
  async run(ctx, input) {
    const [eventId, targetUserId, decision, page] = REVIEW_CONTROLS.decide.read(
      input.args,
    );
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
    await reviewThread(ctx, eventId).review("decided", { page, first });
  },
});
