import { z } from "zod";
import { GaveUp, UserError } from "../../actions/errors.ts";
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

const answer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("sent") }),
  z.object({ kind: z.literal("refused"), reason: z.string() }),
  z.object({ kind: z.literal("ended"), reason: z.string() }),
]);

type Answer = z.output<typeof answer>;

async function sendPing(
  ctx: ActionContext,
  eventId: number,
  claim: PingClaim,
  resumed: boolean,
): Promise<Answer> {
  if (resumed) {
    const found = await pingState(ctx.db, eventId);
    if (found?.state !== "ACTIVE") {
      return { kind: "ended", reason: pingRefusal(found) };
    }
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
    return { kind: "refused", reason: discordReason(refused) };
  }
}

export const eventPing = defineAction({
  kind: "event.ping",
  input: button,
  reportsSuccess: true,
  async run(ctx, input) {
    const eventId = eventIdOf(input.args);
    const actorId = actorOf(ctx);
    let resumed = true;
    const claim = await ctx.commit(
      "claim",
      async (tx) => {
        resumed = false;
        const at = ctx.clock.now();
        const row = await claimPing(tx, eventId, at);
        if (row === undefined) {
          throw new UserError(pingRefusal(await pingState(tx, eventId)));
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
        { label: "Summary updated", required: false },
      );
    const sent = await ctx
      .step("ping", () => sendPing(ctx, eventId, claim, resumed), {
        label: "Event Ping request to Discord",
        mode: "once",
        result: answer,
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof StepFailed)) throw error;
        await syncSummary();
        throw new GaveUp(pingUnconfirmed(ctx.config.channels.eventPing));
      });
    if (sent.kind === "sent") {
      await syncSummary();
    } else {
      await ctx.commit(
        "release",
        (tx) => releasePing(tx, eventId, new Date(claim.at)),
        { label: "Event Ping claim released" },
      );
    }
    if (sent.kind === "ended") throw new UserError(sent.reason);
    const outcome = sent.kind === "sent" ? PING_SENT : PING_REFUSED;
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
    if (sent.kind === "refused") throw new UserError(pingNotSent(sent.reason));
    return "Event Ping sent successfully.";
  },
});
