import { z } from "zod";
import { UserError, type Refusal } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { addChild, stillHolds } from "./channel-store.ts";
import { syncEventMessages } from "./messages.ts";
import { childName } from "./policy.ts";
import { loadEvent, type EventView } from "./store.ts";
import {
  alreadyParent,
  alreadyTracked,
  childAdded,
  childNotice,
  eventNotFound,
  nextFor,
  RESERVED_NEXT,
  reservedMessage,
  stateLabel,
  summaryRemedy,
} from "./view.ts";

const NOTICE_REMEDY =
  "Check the event thread and the channels. I will not send it again.";

const NOT_IN_SERVER: Refusal = [
  "I could not find you in this server, so I cannot record who added the channel.",
  "Ask another operator to add it.",
];

async function targetChannel(
  ctx: ActionContext,
  actorId: string,
  chosen: string | undefined,
): Promise<string> {
  if (chosen === undefined) {
    const current = await ctx.discord.voiceChannelOf(actorId);
    if (current === null) {
      throw new UserError(
        "You are not in a voice channel and did not choose a `channel`.",
        "Join the channel to add, or choose it with `channel`.",
      );
    }
    return current;
  }
  const channels = await ctx.discord.listVoiceChannels();
  if (!channels.some((channel) => channel.id === chosen)) {
    throw new UserError(
      "The chosen `channel` was not found or is not a voice channel.",
      "Pick a voice channel from the list.",
    );
  }
  return chosen;
}

const saved = z.object({ added: z.boolean(), name: z.string() });

const operator = z
  .object({
    userId: z.string(),
    username: z.string(),
    globalName: z.string().nullable(),
    nickname: z.string().nullable(),
    avatarUrl: z.string(),
  })
  .nullable();

export const eventAddChannel = defineAction({
  kind: "event.add-channel",
  input: z.object({
    event: z.number().int(),
    channel: z.string().max(20).optional(),
    rename: z.string().max(100).optional(),
  }),
  async run(ctx, input) {
    const eventId = input.event;
    const actorId = ctx.action.actorDiscordUserId;
    if (actorId === null) throw new Error(`${ctx.action.ref} has no actor`);
    const channelId = await ctx.step(
      "channel",
      () => targetChannel(ctx, actorId, input.channel),
      { label: "Voice channel checked", result: z.string() },
    );
    const actor = await ctx.step(
      "operator",
      async () => {
        const member =
          (await ctx.discord.getMember(actorId)) ??
          (await ctx.discord.fetchMember(actorId));
        if (member === null) return null;
        const { userId, username, globalName, nickname, avatarUrl } = member;
        return { userId, username, globalName, nickname, avatarUrl };
      },
      { label: "Operator found", result: operator },
    );
    const { added, name } = await ctx.commit(
      "child",
      async (tx) => {
        const child = {
          eventId,
          channelId,
          actorDiscordUserId: actorId,
          actor,
        };
        const result = await addChild(tx, child);
        if (result.kind === "reserved") {
          throw new UserError(
            reservedMessage(channelId, result.holder),
            RESERVED_NEXT,
          );
        }
        if (result.kind === "closed") {
          if (result.state === undefined) throw eventNotFound();
          throw new UserError(
            `That event is ${stateLabel(result.state)}, so channels cannot be added to it. Nothing was changed.`,
            nextFor(result.state),
          );
        }
        if (result.kind === "unknownActor") {
          throw new UserError(...NOT_IN_SERVER);
        }
        if (result.kind === "parent") {
          throw new UserError(
            alreadyParent(channelId, result.name),
            "Nothing more to do.",
          );
        }
        return { added: result.kind === "added", name: result.name };
      },
      { label: "Sub channel saved", result: saved },
    );
    let view: EventView | undefined;
    if (added) {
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
      view ??= await loadEvent(ctx.db, eventId);
    }
    const parentId =
      view?.channels.find((c) => c.kind === "PARENT_VC")?.channelId ?? null;
    if (added) {
      const notice = childNotice(actorId, channelId, parentId, name);
      const targets = [
        ["thread", view?.threadId ?? null, "Notice posted in the thread"],
        ["child", channelId, "Notice posted in the sub channel"],
        ["parent", parentId, "Notice posted in the Main channel"],
      ] as const;
      for (const [key, target, label] of targets) {
        if (target === null) continue;
        await ctx.step(
          `notice-${key}`,
          () =>
            ctx.discord.sendMessage(target, notice, {
              nonce: `${ctx.action.id}:n${key}`,
            }),
          { label, mode: "once", required: false, remedy: NOTICE_REMEDY },
        );
      }
    }
    const rename = childName(input.rename);
    if (rename !== null) {
      await ctx.step(
        "rename",
        async () => {
          if (!(await stillHolds(ctx.db, eventId, channelId))) return;
          await ctx.discord.renameChannel(
            channelId,
            rename,
            `Event add-channel by ${actor?.username ?? actorId}`,
          );
        },
        {
          label: "Sub channel renamed",
          required: false,
          remedy: "Rename the sub channel by hand.",
        },
      );
    }
    return added
      ? childAdded(channelId, parentId, name)
      : alreadyTracked(channelId, name);
  },
});
