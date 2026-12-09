import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction } from "../../actions/steps.ts";
import { STALE_CONTROL } from "../../discord/replies.ts";
import { button } from "../events/actions.ts";
import {
  markReviewReady,
  reviewState,
  setDecision,
  type ReviewView,
} from "./store.ts";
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
    if (!parsed.success) throw new UserError(...STALE_CONTROL);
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
    await reviewThread(ctx, eventId).review("decided", { page, first });
  },
});
