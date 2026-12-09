import { z } from "zod";
import { GaveUp, UserError } from "../../actions/errors.ts";
import { StepFailed } from "../../actions/interrupts.ts";
import {
  defineAction,
  enteredFirstTime,
  type ActionContext,
} from "../../actions/steps.ts";
import { eventSessionState } from "../../db/schema/index.ts";
import type { Message } from "../../discord/port.ts";
import { STALE_CONTROL } from "../../discord/replies.ts";
import { postTimeline, syncEventMessages } from "./messages.ts";
import {
  isExpectedDuration,
  parentChannelName,
  reservesChannel,
  reusableThread,
  SETUP_KIND,
  threadName,
} from "./policy.ts";
import {
  createDraft,
  eventState,
  storeThread,
  threadClaims,
  transitionEvent,
  type EventView,
  type Host,
} from "./store.ts";
import {
  cancelLine,
  eventNotFound,
  noLongerIn,
  RENAME_REMEDY,
  RESERVED_NEXT,
  reservedMessage,
  setupDone,
  setupLine,
  startLine,
  setupFailedKept,
  STILL_SETTING_UP,
  summaryRemedy,
  THREAD_REMEDY,
  threadFailed,
  TIMELINE_REMEDY,
  threadStarter,
} from "./view.ts";

const caller = z.object({
  channelId: z.string(),
  host: z.object({
    userId: z.string(),
    username: z.string(),
    globalName: z.string().nullable(),
    nickname: z.string().nullable(),
    avatarUrl: z.string(),
  }),
});

const draftSaved = z.object({
  eventId: z.number(),
  hostUserId: z.string(),
  tierName: z.string(),
});

export function actorOf(ctx: ActionContext): string {
  const actor = ctx.action.actorDiscordUserId;
  if (actor === null) throw new Error(`${ctx.action.ref} has no actor`);
  return actor;
}

async function findCaller(ctx: ActionContext, actorId: string) {
  const channelId = await ctx.discord.voiceChannelOf(actorId);
  if (channelId === null) {
    throw new UserError(
      "You are not in a voice channel, so I cannot tell which channel the event is for.",
      "Join the event's voice channel, then run `/event setup` again.",
    );
  }
  const member = await ctx.discord.getMember(actorId);
  if (member === null) {
    throw new UserError(
      "I could not find you in this server, so I cannot record you as the host.",
      "Ask another operator to set up the event.",
    );
  }
  const { userId, username, globalName, nickname, avatarUrl } = member;
  const host: Host = { userId, username, globalName, nickname, avatarUrl };
  return { channelId, host };
}

const THREAD_BEGUN = "Thread creation started";

async function ensureThread(
  ctx: ActionContext,
  draft: { readonly eventId: number; readonly tierName: string },
  eventName: string,
  host: Pick<Host, "userId" | "username">,
  recovering: boolean,
): Promise<string> {
  const { eventId, tierName } = draft;
  const parent = ctx.config.channels.eventTracking;
  const name = threadName(tierName, eventName);
  const found = recovering ? await ctx.discord.listThreads(parent, name) : [];
  if (found.length > 0) {
    const claims = await threadClaims(ctx.db, found, eventId);
    const reusable = reusableThread(found, name, claims);
    if (reusable !== null) return reusable;
  }
  const message = threadStarter(tierName, eventName);
  const reason = `Event draft created by ${host.username} (${host.userId})`;
  const thread = { name, message, reason };
  return (await ctx.discord.createThread(parent, thread)).threadId;
}

const cancelOutcome = z.union([
  z.enum(eventSessionState.enumValues),
  z.object({ id: z.number() }).loose(),
  z.null(),
  z.undefined(),
]);

async function orCancel<T>(
  ctx: ActionContext,
  draft: { readonly eventId: number; readonly channelId: string },
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof StepFailed)) throw error;
    const saved = await ctx.commit(
      "cancel",
      async (tx) => {
        const moved = await transitionEvent(tx, {
          eventId: draft.eventId,
          from: "DRAFT",
          to: "CANCELLED",
        });
        if (moved !== undefined) return null;
        return (await eventState(tx, draft.eventId)) ?? null;
      },
      { label: "Cancel if still a draft", result: cancelOutcome },
    );
    const kept =
      saved === undefined
        ? ((await eventState(ctx.db, draft.eventId)) ?? null)
        : typeof saved === "string"
          ? saved
          : null;
    if (kept !== null) throw new GaveUp(...setupFailedKept(kept));
    throw new GaveUp(...threadFailed(draft.channelId));
  }
}

export const eventSetup = defineAction({
  kind: SETUP_KIND,
  input: z.object({
    tier: z.string(),
    name: z.string(),
    expected_duration: z.number().int(),
  }),
  async run(ctx, input) {
    const name = input.name.trim();
    if (name.length === 0)
      throw new UserError(
        "The event needs a name.",
        "Run `/event setup` again with a name.",
      );
    if (!isExpectedDuration(input.expected_duration)) {
      throw new UserError(
        "That expected duration is not one of the choices, so nothing was changed.",
        "Run `/event setup` again and pick 1 hour, 1.5 hours, 2 hours, 2.5 hours, or 3 hours.",
      );
    }
    const actorId = actorOf(ctx);
    const { channelId, host } = await ctx.step(
      "caller",
      () => findCaller(ctx, actorId),
      { label: "Voice channel checked", result: caller },
    );
    const draft = await ctx.commit(
      "draft",
      async (tx) => {
        const saved = await createDraft(tx, {
          actionId: ctx.action.id,
          channelId,
          tierCode: input.tier,
          name,
          expectedDuration: input.expected_duration,
          host,
          now: ctx.clock.now(),
        });
        if (saved.kind === "unknownTier") {
          throw new UserError(
            "That event tier is no longer available.",
            "Run `/event setup` again and pick a tier from the list.",
          );
        }
        if (saved.kind === "reserved") {
          throw new UserError(
            reservedMessage(channelId, saved.holder),
            RESERVED_NEXT,
          );
        }
        const { eventId, hostUserId, tierName } = saved;
        return { eventId, hostUserId, tierName };
      },
      { label: "Draft saved", result: draftSaved },
    );
    const { eventId } = draft;
    const reserved = { eventId, channelId };
    const first = await enteredFirstTime(ctx, "thread-begun", THREAD_BEGUN);
    const threadId = await orCancel(ctx, reserved, () =>
      ctx.step("thread", () => ensureThread(ctx, draft, name, host, !first), {
        label: "Event thread created",
        result: z.string(),
      }),
    );
    await ctx.commit(
      "thread-saved",
      (tx) =>
        storeThread(tx, {
          eventId,
          threadId,
          addedByUserId: draft.hostUserId,
          actionId: ctx.action.id,
        }),
      { label: "Event thread saved" },
    );
    let view: EventView | undefined;
    await orCancel(ctx, reserved, () =>
      ctx.step(
        "summary",
        async () => {
          const only = ["TRACKING_SUMMARY"] as const;
          view = await syncEventMessages(ctx, eventId, { only });
        },
        { label: "Summary posted in the thread" },
      ),
    );
    await ctx.step(
      "voice-summary",
      async () => {
        const only = ["TRACKING_SUMMARY_PARENT_VC"] as const;
        await syncEventMessages(ctx, eventId, { only, view });
      },
      {
        label: "Summary posted in the voice channel's chat",
        required: false,
        remedy: summaryRemedy(eventId),
      },
    );
    await ctx.step(
      "timeline",
      () =>
        ctx.discord.sendMessage(threadId, setupLine(name, actorId), {
          nonce: `${ctx.action.id}:tl`,
        }),
      {
        label: "Timeline line posted",
        mode: "once",
        required: false,
        remedy: THREAD_REMEDY,
      },
    );
    await ctx.step(
      "rename",
      async () => {
        const state = await eventState(ctx.db, eventId);
        if (state === undefined || !reservesChannel(state)) return;
        await ctx.discord.renameChannel(
          channelId,
          parentChannelName(draft.tierName, name),
          `Event draft created by ${host.username}`,
        );
      },
      {
        label: "Voice channel renamed",
        required: false,
        remedy: RENAME_REMEDY,
      },
    );
    return setupDone(name, threadId);
  },
});

export const button = z.object({
  args: z.array(z.string()),
  messageId: z.string(),
});

export function eventIdOf(args: readonly string[]): number {
  const eventId = Number(args[0]);
  if (!Number.isSafeInteger(eventId)) throw new UserError(...STALE_CONTROL);
  return eventId;
}

const fromDraft = (change: {
  readonly name: string;
  readonly to: "ACTIVE" | "CANCELLED";
  readonly label: string;
  readonly line: (eventName: string, actorId: string) => Message;
}) => ({
  input: button,
  async run(ctx: ActionContext, input: z.output<typeof button>) {
    const eventId = eventIdOf(input.args);
    const actorId = actorOf(ctx);
    const name = await ctx.commit(
      change.name,
      async (tx) => {
        const now = ctx.clock.now();
        const moved = await transitionEvent(tx, {
          eventId,
          from: "DRAFT",
          to: change.to,
          set:
            change.to === "ACTIVE"
              ? { startedAt: now, trackingLastTickAt: now }
              : {},
          threadReady: change.to === "ACTIVE",
        });
        if (moved !== undefined) return moved.name;
        const state = await eventState(tx, eventId);
        if (state === "DRAFT") throw new UserError(...STILL_SETTING_UP);
        throw state === undefined
          ? eventNotFound()
          : noLongerIn("DRAFT", state);
      },
      { label: change.label, result: z.string() },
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
      () => postTimeline(ctx, eventId, change.line(name, actorId), view),
      {
        label: "Timeline line posted",
        mode: "once",
        required: false,
        remedy: TIMELINE_REMEDY,
      },
    );
  },
});

export const eventCancel = defineAction({
  kind: "event.cancel",
  ...fromDraft({
    name: "cancel",
    to: "CANCELLED",
    label: "Draft cancelled",
    line: cancelLine,
  }),
});

export const eventStart = defineAction({
  kind: "event.start",
  ...fromDraft({
    name: "start",
    to: "ACTIVE",
    label: "Event started",
    line: startLine,
  }),
});
