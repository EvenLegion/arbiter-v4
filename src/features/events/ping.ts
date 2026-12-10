import { z } from "zod";
import {
  GaveUp,
  NOTHING_MORE,
  UserError,
  type Refusal,
} from "../../actions/errors.ts";
import { StepFailed } from "../../actions/interrupts.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { discordKindOf, discordReason } from "../../discord/replies.ts";
import { actorOf, button } from "./actions.ts";
import { EVENT_CONTROLS } from "./controls.ts";
import { definiteRefusal } from "./policy.ts";
import { claimPing, pingState, releasePing, type PingClaim } from "./store.ts";
import { trackingThread } from "./thread.ts";
import {
  PING_MISSING,
  PING_REFUSED,
  PING_SENT,
  pingAudit,
  pingMessage,
  pingMissing,
  pingNotSent,
  pingRefusal,
  pingUnconfirmed,
} from "./view.ts";

const claimed = z.object({
  name: z.string(),
  threadId: z.string(),
  parentChannelId: z.string(),
  at: z.string(),
});

const answer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sent") }),
  z.object({
    kind: z.literal("refused"),
    reason: z.string(),
    discord: z.string().optional(),
  }),
  z.object({
    kind: z.literal("ended"),
    reason: z.string(),
    refusal: z.tuple([z.string(), z.string()]).optional(),
  }),
]);

type Answer = z.output<typeof answer>;

type Missing = { readonly kind: "missing" };

const CLOCK_SKEW_MS = 10_000;

async function checkPing(
  ctx: ActionContext,
  claim: PingClaim & { readonly at: string },
): Promise<Answer | Missing> {
  const channelId = ctx.config.channels.eventPing;
  const { content } = pingMessage(
    ctx.config.events.pingRoleId,
    claim.name,
    claim.parentChannelId,
  );
  const posted = await ctx.step(
    "ping-check",
    async () => {
      const access = await ctx.discord.channelAccess(channelId);
      if (access?.view !== true || !access.readHistory) {
        throw new DiscordError("permission", "cannot read the ping channel");
      }
      return (
        (await ctx.discord.findOwnMessage(channelId, {
          after: new Date(Date.parse(claim.at) - CLOCK_SKEW_MS),
          content: content ?? "",
        })) !== null
      );
    },
    { label: "Event Ping check in the ping channel", result: z.boolean() },
  );
  return posted ? { kind: "sent" } : { kind: "missing" };
}

function firstSentence(message: string): Refusal {
  const end = message.indexOf(". ");
  return end === -1
    ? [message, NOTHING_MORE]
    : [message.slice(0, end + 1), message.slice(end + 2)];
}

async function sendPing(
  ctx: ActionContext,
  eventId: number,
  claim: PingClaim,
  found: Awaited<ReturnType<typeof pingState>>,
): Promise<Answer> {
  if (found?.state !== "ACTIVE") {
    const refusal = pingRefusal(found, ctx.config.channels.eventPing);
    return {
      kind: "ended",
      reason: refusal.message,
      refusal: [refusal.reason, refusal.next],
    };
  }
  const { pingRoleId } = ctx.config.events;
  const message = pingMessage(pingRoleId, claim.name, claim.parentChannelId);
  try {
    await ctx.discord.sendMessage(ctx.config.channels.eventPing, message, {
      nonce: `event-ping-${eventId}`,
    });
    return { kind: "sent" };
  } catch (error) {
    const refused = definiteRefusal(error);
    if (refused === null) throw error;
    return {
      kind: "refused",
      reason: discordReason(refused),
      discord: refused,
    };
  }
}

export const eventPing = defineAction({
  kind: "event.ping",
  input: button,
  reportsSuccess: true,
  async run(ctx, input) {
    const [eventId] = EVENT_CONTROLS.ping.read(input.args);
    const actorId = actorOf(ctx);
    const claim = await ctx.commit(
      "claim",
      async (tx) => {
        const at = ctx.clock.now();
        const row = await claimPing(tx, eventId, at);
        if (row === undefined) {
          throw pingRefusal(
            await pingState(tx, eventId),
            ctx.config.channels.eventPing,
          );
        }
        return { ...row, at: at.toISOString() };
      },
      { label: "Event Ping claimed", result: claimed },
    );
    const thread = trackingThread(ctx, eventId, { threadId: claim.threadId });
    const found = await pingState(ctx.db, eventId);
    const sent = await ctx
      .step("ping", () => sendPing(ctx, eventId, claim, found), {
        label: "Event Ping request to Discord",
        mode: "once",
        result: answer,
      })
      .catch(async (error: unknown): Promise<Answer | Missing> => {
        if (!(error instanceof StepFailed)) throw error;
        return checkPing(ctx, claim).catch(async (failed: unknown) => {
          if (!(failed instanceof StepFailed)) throw failed;
          await thread.summary();
          throw new GaveUp(...pingUnconfirmed(ctx.config.channels.eventPing));
        });
      });
    if (sent.kind !== "sent") {
      await ctx.commit(
        "release",
        (tx) => releasePing(tx, eventId, new Date(claim.at)),
        { label: "Event Ping claim released" },
      );
    }
    await thread.summary();
    if (sent.kind === "ended") {
      throw new UserError(...(sent.refusal ?? firstSentence(sent.reason)));
    }
    const outcome =
      sent.kind === "sent"
        ? PING_SENT
        : sent.kind === "missing"
          ? PING_MISSING
          : PING_REFUSED;
    await thread.post("audit", pingAudit(claim.name, actorId, outcome));
    if (sent.kind === "missing") {
      throw new GaveUp(...pingMissing(ctx.config.channels.eventPing));
    }
    if (sent.kind === "refused") {
      throw pingNotSent(
        sent.discord ?? discordKindOf(sent.reason),
        sent.reason,
        ctx.config.channels.eventPing,
      );
    }
    return "Event Ping sent successfully.";
  },
});
