import { UserError } from "../../actions/errors.ts";
import { NO_LONGER_ACTIVE } from "../../discord/replies.ts";
import { button, type Route } from "../../discord/routes.ts";
import { eventNotFound } from "../events/view.ts";
import { reviewDecide } from "./actions.ts";
import { eventFinalize } from "./finalize.ts";
import { loadReview } from "./store.ts";
import { reviewView } from "./view.ts";

const page = button({
  id: "review:page",
  requires: "eventOperator",
  kind: "read",
  run: async (ix, app) => {
    const [eventId = NaN, requested = NaN] = ix.args.map(Number);
    if (!Number.isSafeInteger(eventId) || !Number.isSafeInteger(requested)) {
      throw new UserError(NO_LONGER_ACTIVE);
    }
    await ix.deferUpdate();
    const review = await loadReview(app.db, eventId, requested);
    if (review === undefined) throw eventNotFound();
    const interval = app.config.events.trackingIntervalSeconds;
    await app.discord.editReply(ix.token, reviewView(review, interval));
  },
});

const decide = button({
  id: "review:decide",
  requires: "eventOperator",
  kind: "action",
  action: reviewDecide,
});

const submit = button({
  id: "review:submit",
  requires: "eventOperator",
  kind: "action",
  action: eventFinalize,
});

export const reviewRoutes: readonly Route[] = [page, decide, submit];
