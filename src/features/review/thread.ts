import type { ActionContext, StepOptions } from "../../actions/steps.ts";
import { settleMessages, type Placement } from "../events/messages.ts";
import { pendingActionId } from "../events/policy.ts";
import {
  trackingThread,
  type Known,
  type TrackingThread,
} from "../events/thread.ts";
import { resyncRemedy } from "../events/view.ts";
import { loadReview, type ReviewView } from "./store.ts";
import {
  FINALIZED_REVIEW_REMEDY,
  NOT_IMPORTED,
  notImported,
  REVIEW_REMEDY,
  reviewFooter,
  reviewView,
} from "./view.ts";

type ReviewContext = Pick<
  ActionContext,
  "db" | "discord" | "action" | "step" | "config" | "log"
>;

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

async function syncReview(
  ctx: ReviewContext,
  eventId: number,
  page: number,
  first: ReviewView | undefined,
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

export type ReviewStep = "ended" | "posted" | "ready" | "decided" | "finalized";

interface ReviewSpec {
  readonly label: string;
  readonly remedy?: (eventId: number) => string;
  readonly checksImport?: true;
}

const REVIEW: Readonly<Record<ReviewStep, ReviewSpec>> = {
  ended: { label: "Review message posted", remedy: resyncRemedy },
  posted: { label: "Review message posted" },
  ready: { label: "Review message posted", checksImport: true },
  decided: { label: "Review message updated", remedy: REVIEW_REMEDY },
  finalized: {
    label: "Review message updated",
    remedy: () => FINALIZED_REVIEW_REMEDY,
  },
};

export interface ReviewPage {
  readonly page: number;
  readonly first: ReviewView | undefined;
}

export interface ReviewThread extends TrackingThread {
  readonly review: (as: ReviewStep, shown?: ReviewPage) => Promise<void>;
}

export function reviewThread(
  ctx: ReviewContext,
  eventId: number,
  seed: Known = {},
): ReviewThread {
  return {
    ...trackingThread(ctx, eventId, seed),
    async review(as, shown = { page: 1, first: undefined }) {
      const spec = REVIEW[as];
      const options: StepOptions =
        spec.remedy === undefined
          ? { label: spec.label }
          : {
              label: spec.label,
              required: false,
              remedy: spec.remedy(eventId),
            };
      await ctx.step(
        "review",
        async () => {
          let { first } = shown;
          if (spec.checksImport === true) {
            first = await loadReview(ctx.db, eventId);
            if (first !== undefined && notImported(first)) {
              ctx.log.error({ eventId }, NOT_IMPORTED);
            }
          }
          await syncReview(ctx, eventId, shown.page, first);
        },
        options,
      );
    },
  };
}
