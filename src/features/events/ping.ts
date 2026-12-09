import { z } from "zod";
import {
  GaveUp,
  NOTHING_MORE,
  UserError,
  type Refusal,
} from "../../actions/errors.ts";
import { StepFailed } from "../../actions/interrupts.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { discordKindOf, discordReason } from "../../discord/replies.ts";
import { actorOf, button, eventIdOf } from "./actions.ts";
import { syncEventMessages } from "./messages.ts";
import { definiteRefusal } from "./policy.ts";
import { claimPing, pingState, releasePing, type PingClaim } from "./store.ts";
import {
  PING_REFUSED,
  PING_SENT,
  pingAudit,
  pingMessage,
  pingNotSent,
  pingRefusal,
  pingUnconfirmed,
  summaryRemedy,
  THREAD_REMEDY,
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
    const eventId = eventIdOf(input.args);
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
    const syncSummary = () =>
      ctx.step(
        "summary",
        async () => {
          await syncEventMessages(ctx, eventId);
        },
        {
          label: "Summary updated",
          required: false,
          remedy: summaryRemedy(eventId),
        },
      );
    const found = await pingState(ctx.db, eventId);
    const sent = await ctx
      .step("ping", () => sendPing(ctx, eventId, claim, found), {
        label: "Event Ping request to Discord",
        mode: "once",
        result: answer,
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof StepFailed)) throw error;
        await syncSummary();
        throw new GaveUp(...pingUnconfirmed(ctx.config.channels.eventPing));
      });
    if (sent.kind === "sent") {
      await syncSummary();
    } else {
      await ctx.commit(
        "release",
        (tx) => releasePing(tx, eventId, new Date(claim.at)),
        { label: "Event Ping claim released" },
      );
      await syncSummary();
    }
    if (sent.kind === "ended") {
      throw new UserError(...(sent.refusal ?? firstSentence(sent.reason)));
    }
    const outcome = sent.kind === "sent" ? PING_SENT : PING_REFUSED;
    await ctx.step(
      "audit",
      () =>
        ctx.discord.sendMessage(
          claim.threadId,
          pingAudit(claim.name, actorId, outcome),
          { nonce: `${ctx.action.id}:audit` },
        ),
      {
        label: "Audit line posted",
        mode: "once",
        required: false,
        remedy: THREAD_REMEDY,
      },
    );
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
