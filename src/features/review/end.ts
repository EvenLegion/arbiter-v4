import { z } from "zod";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { actorOf, button } from "../events/actions.ts";
import { EVENT_CONTROLS } from "../events/controls.ts";
import { createAttendance } from "../events/attendance.ts";
import { reservedChannels } from "../events/channel-store.ts";
import { eventState } from "../events/store.ts";
import type { TrackingThread } from "../events/thread.ts";
import {
  ENDED_CHANNEL_NAME,
  endLine,
  eventNotFound,
  feedbackMessage,
  noLongerIn,
  RENAME_REMEDY,
} from "../events/view.ts";
import { endEvent } from "./store.ts";
import { reviewThread } from "./thread.ts";

async function renameParent(
  ctx: ActionContext,
  thread: TrackingThread,
  actorId: string,
): Promise<void> {
  const { channels } = await thread.view();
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
    const [eventId] = EVENT_CONTROLS.end.read(input.args);
    const actorId = actorOf(ctx);
    const now = ctx.clock.now();
    const attendance = createAttendance({
      discord: ctx.discord,
      intervalSeconds: ctx.config.events.trackingIntervalSeconds,
    });
    const sample = await attendance.sampleIfDue(ctx.db, eventId, now);
    const name = await ctx.commit(
      "end",
      async (tx) => {
        if (sample !== null) await attendance.credit(tx, sample);
        const ended = await endEvent(tx, eventId, now);
        if (ended !== undefined) return ended;
        const state = await eventState(tx, eventId);
        throw state === undefined
          ? eventNotFound()
          : noLongerIn("ACTIVE", state);
      },
      { label: "Event ended and review ready", result: z.string() },
    );
    const thread = reviewThread(ctx, eventId);
    await thread.summary();
    await thread.post("timeline", endLine(name, actorId));
    const feedback = feedbackMessage(ctx.config.events, name);
    if (feedback !== null) await thread.post("feedback", feedback);
    await thread.review("ended");
    await ctx.step("rename", () => renameParent(ctx, thread, actorId), {
      label: "Voice channel renamed",
      required: false,
      remedy: RENAME_REMEDY,
    });
  },
});
