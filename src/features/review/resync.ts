import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction } from "../../actions/steps.ts";
import { pendingActionId } from "../events/policy.ts";
import { loadEvent } from "../events/store.ts";
import { eventNotFound } from "../events/view.ts";
import { markReviewReady } from "./store.ts";
import { reviewThread } from "./thread.ts";

export const eventResync = defineAction({
  kind: "event.resync",
  input: z.object({ event: z.number().int().positive() }),
  async run(ctx, { event: eventId }) {
    const view = await loadEvent(ctx.db, eventId);
    if (view === undefined) throw eventNotFound();
    if (view.threadId === null || pendingActionId(view.threadId) !== null) {
      throw new UserError(
        `Event ${eventId} has no thread yet, so it has no messages to re-sync. Nothing was changed.`,
        "If its setup is still running, wait for the thread to appear; if setup failed, run `/event setup` again.",
      );
    }
    const thread = reviewThread(ctx, eventId, { view });
    await thread.summary("resync");
    if (view.state !== "ENDED_PENDING_REVIEW") return;
    await ctx.commit(
      "ready",
      (tx) => markReviewReady(tx, eventId, ctx.clock.now()),
      { label: "Review ready" },
    );
    await thread.review("posted");
  },
});
