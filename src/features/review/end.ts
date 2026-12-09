import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../actions/store.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import type { Member } from "../../discord/port.ts";
import { event, eventChannel } from "../../db/schema/index.ts";
import { ensureUsers } from "../members/store.ts";
import { actorOf, button, eventIdOf } from "../events/actions.ts";
import { reservedChannels } from "../events/channel-store.ts";
import { isDue, TRACKED_KINDS, voiceSnapshot } from "../events/policy.ts";
import { eventState } from "../events/store.ts";
import type { TrackingThread } from "../events/thread.ts";
import { tickEvent } from "../events/tick.sql.ts";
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

interface DueSample {
  readonly channels: number;
  readonly present: readonly Member[];
}

async function sampleIfDue(
  ctx: ActionContext,
  eventId: number,
  now: Date,
): Promise<DueSample | null> {
  const row = await ctx.db.query.event.findFirst({
    where: and(eq(event.id, eventId), eq(event.state, "ACTIVE")),
    columns: { trackingLastTickAt: true, startedAt: true },
    with: {
      channels: {
        columns: { channelId: true },
        where: inArray(eventChannel.kind, [...TRACKED_KINDS]),
      },
    },
  });
  const last = row?.trackingLastTickAt ?? row?.startedAt ?? null;
  const seconds = ctx.config.events.trackingIntervalSeconds;
  if (row === undefined || last === null || !isDue(last, now, seconds)) {
    return null;
  }
  if (!ctx.discord.gatewayReady()) return null;
  const lists = await Promise.all(
    row.channels.map((c) => ctx.discord.voiceMembers(c.channelId)),
  );
  return { channels: row.channels.length, present: voiceSnapshot(lists) };
}

async function creditSample(
  ctx: ActionContext,
  tx: Tx,
  eventId: number,
  now: Date,
  sample: DueSample,
): Promise<void> {
  await ensureUsers(tx, sample.present);
  await tickEvent(tx, {
    eventId,
    now,
    intervalSeconds: ctx.config.events.trackingIntervalSeconds,
    channels: sample.channels,
    discordUserIds: sample.present.map((m) => m.userId),
  });
}

export const eventEnd = defineAction({
  kind: "event.end",
  input: button,
  async run(ctx, input) {
    const eventId = eventIdOf(input.args);
    const actorId = actorOf(ctx);
    const now = ctx.clock.now();
    const sample = await sampleIfDue(ctx, eventId, now);
    const name = await ctx.commit(
      "end",
      async (tx) => {
        if (sample !== null) await creditSample(ctx, tx, eventId, now, sample);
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
