import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { button, command, type Route } from "../../discord/routes.ts";
import { EVENT_CONTROLS } from "../events/controls.ts";
import { eventNotFound } from "../events/view.ts";
import { reviewDecide, reviewReady } from "./actions.ts";
import { REVIEW_CONTROLS } from "./controls.ts";
import { eventEnd } from "./end.ts";
import { eventFinalize } from "./finalize.ts";
import { eventResync } from "./resync.ts";
import { loadReview } from "./store.ts";
import { reviewView } from "./view.ts";

const end = button({
  id: EVENT_CONTROLS.end.route,
  requires: "eventOperator",
  kind: "action",
  action: eventEnd,
});

const resync = command({
  name: "staff event resync",
  description: "Post or update an event's summary and review messages again",
  options: [
    {
      type: ApplicationCommandOptionType.Integer,
      name: "event",
      description: "Event session ID, shown in the footer of its messages",
      required: true,
      min_value: 1,
    },
  ],
  requires: "staff",
  kind: "action",
  action: eventResync,
  reply: "ephemeral",
});

const page = button({
  id: REVIEW_CONTROLS.page.route,
  requires: "eventOperator",
  kind: "read",
  run: async (ix, app) => {
    const [eventId, requested] = REVIEW_CONTROLS.page.read(ix.args);
    await ix.deferUpdate();
    const review = await loadReview(app.db, eventId, requested);
    if (review === undefined) throw eventNotFound();
    const interval = app.config.events.trackingIntervalSeconds;
    await app.discord.editReply(ix.token, reviewView(review, interval));
  },
});

const decide = button({
  id: REVIEW_CONTROLS.decide.route,
  requires: "eventOperator",
  kind: "action",
  action: reviewDecide,
});

const submit = button({
  id: REVIEW_CONTROLS.submit.route,
  requires: "eventOperator",
  kind: "action",
  action: eventFinalize,
});

export const reviewRoutes: readonly Route[] = [
  end,
  resync,
  page,
  decide,
  submit,
];

export const reviewActions = [
  eventEnd,
  eventResync,
  reviewReady,
  reviewDecide,
  eventFinalize,
];
