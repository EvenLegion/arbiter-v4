import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { syncReview } from "../review/actions.ts";
import { endEvent } from "../review/store.ts";
import { actorOf, button, eventIdOf } from "./actions.ts";
import { reservedChannels } from "./channel-store.ts";
import { load, postTimeline, syncEventMessages } from "./messages.ts";
import { eventState, type EventView } from "./store.ts";
import {
  ENDED_CHANNEL_NAME,
  endLine,
  eventNotFound,
  feedbackMessage,
  noLongerIn,
  RENAME_REMEDY,
  resyncRemedy,
  summaryRemedy,
  FEEDBACK_REMEDY,
  TIMELINE_REMEDY,
} from "./view.ts";

async function renameParent(
  ctx: ActionContext,
  eventId: number,
  view: EventView | undefined,
  actorId: string,
): Promise<void> {
  const { channels } = view ?? (await load(ctx, eventId));
  const parent = channels.find((c) => c.kind === "PARENT_VC");
  if (parent === undefined) return;
  if ((await reservedChannels(ctx.db)).has(parent.channelId)) return;
  const actor = await ctx.discord.getMember(actorId);
  await ctx.discord.renameChannel(
    parent.channelId,
    ENDED_CHANNEL_NAME,
    `Event ended by ${actor?.username ?? actorId}`,
  );
}

export const eventEnd = defineAction({
  kind: "event.end",
  input: button,
  async run(ctx, input) {
    const eventId = eventIdOf(input.args);
    const actorId = actorOf(ctx);
    const name = await ctx.commit(
      "end",
      async (tx) => {
        const ended = await endEvent(tx, eventId, ctx.clock.now());
        if (ended !== undefined) return ended;
        const state = await eventState(tx, eventId);
        throw state === undefined
          ? eventNotFound()
          : noLongerIn("ACTIVE", state);
      },
      { label: "Event ended and review ready", result: z.string() },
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
      () => postTimeline(ctx, eventId, endLine(name, actorId), view),
      {
        label: "Timeline line posted",
        mode: "once",
        required: false,
        remedy: TIMELINE_REMEDY,
      },
    );
    const feedback = feedbackMessage(ctx.config.events, name);
    if (feedback !== null) {
      await ctx.step(
        "feedback",
        () => postTimeline(ctx, eventId, feedback, view, "fb"),
        {
          label: "Feedback form posted",
          mode: "once",
          required: false,
          remedy: FEEDBACK_REMEDY,
        },
      );
    }
    await ctx.step("review", () => syncReview(ctx, eventId), {
      label: "Review message posted",
      required: false,
      remedy: resyncRemedy(eventId),
    });
    await ctx.step("rename", () => renameParent(ctx, eventId, view, actorId), {
      label: "Voice channel renamed",
      required: false,
      remedy: RENAME_REMEDY,
    });
  },
});
