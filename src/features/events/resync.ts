import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction } from "../../actions/steps.ts";
import { syncReview } from "../review/actions.ts";
import { markReviewReady } from "../review/store.ts";
import { syncEventMessages } from "./messages.ts";
import { pendingActionId } from "./policy.ts";
import { loadEvent } from "./store.ts";
import { eventNotFound, resyncRemedy } from "./view.ts";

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
    const live = view.state === "DRAFT" || view.state === "ACTIVE";
    const options = live ? {} : { only: ["TRACKING_SUMMARY"] as const };
    await ctx.step("summary", () => syncEventMessages(ctx, eventId, options), {
      label: "Summary updated",
      required: false,
      remedy: resyncRemedy(eventId),
    });
    if (view.state !== "ENDED_PENDING_REVIEW") return;
    await ctx.commit(
      "ready",
      (tx) => markReviewReady(tx, eventId, ctx.clock.now()),
      { label: "Review ready" },
    );
    await ctx.step("review", () => syncReview(ctx, eventId), {
      label: "Review message posted",
    });
  },
});
