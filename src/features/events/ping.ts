import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { StepFailed } from "../../actions/interrupts.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { discordReason } from "../../discord/replies.ts";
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
} from "./view.ts";

const claimed = z.object({
  name: z.string(),
  threadId: z.string(),
  parentChannelId: z.string(),
  at: z.string(),
});

async function sendPing(
  ctx: ActionContext,
  eventId: number,
  claim: PingClaim,
): Promise<string | null> {
  const { pingRoleId } = ctx.config.events;
  const message = pingMessage(pingRoleId, claim.name, claim.parentChannelId);
  try {
    await ctx.discord.sendMessage(ctx.config.channels.eventPing, message, {
      nonce: `event-ping-${eventId}`,
    });
    return null;
  } catch (error) {
    const refused = definiteRefusal(error);
    if (refused === null) throw error;
    return discordReason(refused);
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
          throw new UserError(pingRefusal(await pingState(tx, eventId)));
        }
        return { ...row, at: at.toISOString() };
      },
      { label: "Event Ping claimed", result: claimed },
    );
    const refused = await ctx
      .step("ping", () => sendPing(ctx, eventId, claim), {
        label: "Event Ping request to Discord",
        mode: "once",
        result: z.string().nullable(),
      })
      .catch((error: unknown) => {
        if (!(error instanceof StepFailed)) throw error;
        throw new UserError(pingUnconfirmed(ctx.config.channels.eventPing));
      });
    if (refused === null) {
      await ctx.step(
        "summary",
        async () => {
          await syncEventMessages(ctx, eventId);
        },
        { label: "Summary updated", required: false },
      );
    } else {
      await ctx.commit(
        "release",
        (tx) => releasePing(tx, eventId, new Date(claim.at)),
        { label: "Event Ping claim released" },
      );
    }
    const outcome = refused === null ? PING_SENT : PING_REFUSED;
    await ctx.step(
      "audit",
      () =>
        ctx.discord.sendMessage(
          claim.threadId,
          pingAudit(claim.name, actorId, outcome),
          { nonce: `${ctx.action.id}:audit` },
        ),
      { label: "Audit line posted", mode: "once", required: false },
    );
    if (refused !== null) throw new UserError(pingNotSent(refused));
    return "Event Ping sent successfully.";
  },
});
