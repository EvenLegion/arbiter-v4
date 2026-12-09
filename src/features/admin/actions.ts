import { z } from "zod";
import { UserError, type Refusal } from "../../actions/errors.ts";
import type { ActionStatus } from "../../actions/machine.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import { retryAction, type RetryRefusal } from "../../actions/retry.ts";
import { pruneActions, requestCancel } from "../../actions/store.ts";
import type { App } from "../../app.ts";
import { digestIncident, digestSections } from "./digest.ts";
import { retriedPost } from "./view.ts";

const DAY_MS = 24 * 60 * 60_000;

export const PRUNE_AFTER_MS = 90 * DAY_MS;

export const PRUNE_EVERY_MS = DAY_MS;

export const PRUNE_RETRY_MS = 5 * 60_000;

async function cancel(ctx: ActionContext, id: number): Promise<string> {
  const ref = `A-${id}`;
  const status = await ctx.commit(
    "cancel",
    async (tx) => {
      const found = await requestCancel(tx, id, ctx.clock.now());
      if (found === undefined) {
        throw new UserError(
          `${ref} is not queued or running, so there is nothing to cancel.`,
          `Check it with \`/staff actions show action:${id}\`.`,
        );
      }
      return found;
    },
    { label: "Cancel requested", result: z.enum(["QUEUED", "RUNNING"]) },
  );
  const next =
    status === "QUEUED"
      ? "It ends without running further"
      : "It stops at its next checkpoint";
  return `${ref}: cancel requested. ${next}; anything already done stays done. Staff can see details with \`/staff actions show action:${id}\`.`;
}

const commandInput = z.object({ action: z.number().int().positive() });

const actionNumber = z.coerce.number().int().positive();

const pressInput = z.object({
  args: z.tuple([actionNumber]),
  messageId: z.string(),
});

const retryPressInput = z.object({
  args: z.tuple([actionNumber, z.coerce.number().int().nonnegative()]),
  messageId: z.string(),
});

export const cancelAction = defineAction({
  kind: "admin.cancel",
  input: commandInput,
  run: (ctx, input) => cancel(ctx, input.action),
});

export const cancelPressAction = defineAction({
  kind: "admin.cancel-press",
  input: pressInput,
  reportsSuccess: true,
  run: (ctx, { args: [id] }) => cancel(ctx, id),
});

const SHOW = (id: number) =>
  `Check it with \`/staff actions show action:${id}\`.`;

const NOT_FAILED: Record<ActionStatus, string> = {
  FAILED: "changed while I was retrying it.",
  SUCCEEDED: "finished, so there is nothing to retry.",
  PARTIAL:
    "finished with some parts not done, so it cannot be retried. Its report names how to repair each part.",
  CANCELLED:
    "was cancelled, and anything it already did stays done. Read its report before you run the original command again.",
  QUEUED: "is already queued.",
  RUNNING: "is running now.",
};

export const noAction = (id: number): Refusal => [
  `There is no action A-${id}.`,
  "Use `/staff actions list` to find it; actions are deleted 90 days after they end.",
];

function refusalParts(id: number, refusal: RetryRefusal): Refusal {
  const ref = `A-${id}`;
  switch (refusal.reason) {
    case "missing":
      return noAction(id);
    case "not_failed":
      return [`${ref} ${NOT_FAILED[refusal.status]}`, SHOW(id)];
    case "refused":
      return [
        `${ref} failed for a reason a retry cannot fix.`,
        `${SHOW(id)} Read its report and fix what it says before you run the original command again.`,
      ];
    case "no_cause":
    case "unreadable":
      return [
        `${ref} was recorded in a form I cannot resume from.`,
        `${SHOW(id)} Run the original command again only for what it did not do.`,
      ];
    case "unknown_delivery":
      return [
        `${ref} stopped at "${refusal.label}", which may have been sent.`,
        `Check the channel and \`/staff actions show action:${id}\`, then run the original command again only for what it did not do.`,
      ];
    case "unknown_kind":
      return [
        `${ref} is a ${refusal.kind} action, which this version of the bot no longer runs.`,
        "Run the current command for it instead.",
      ];
    case "retried":
      return refusal.status === "QUEUED" || refusal.status === "RUNNING"
        ? [
            `${ref} was already retried since this post and is queued or running.`,
            SHOW(id),
          ]
        : [
            `${ref} was already retried since this post.`,
            `A newer post reports how that retry went. ${SHOW(id)}`,
          ];
    case "held":
      return [
        `${ref} cannot restart while A-${refusal.holder} does the same work.`,
        `Wait for A-${refusal.holder} to end. ${SHOW(refusal.holder)}`,
      ];
    default:
      return refusal satisfies never;
  }
}

export const refusalText = (id: number, refusal: RetryRefusal): UserError =>
  new UserError(...refusalParts(id, refusal));

async function retry(
  ctx: ActionContext,
  id: number,
  retries?: number,
): Promise<string> {
  const ref = `A-${id}`;
  const outcome = await ctx.commit(
    "retry",
    async (tx) => {
      const result = await retryAction(tx, {
        id,
        by: ctx.action.actorDiscordUserId ?? "",
        now: ctx.clock.now(),
        knows: ctx.knows,
        ...(retries === undefined ? {} : { retries }),
      });
      if ("reason" in result) throw refusalText(id, result);
      const records = Object.values(result.kept);
      return {
        kept: records
          .filter((record) => record.status === "done")
          .map((record) => record.label),
        skipped: records
          .filter((record) => record.status !== "done")
          .map((record) => record.label),
        actor: result.actor,
      };
    },
    {
      label: "Queued again",
      result: z.object({
        kept: z.array(z.string()),
        skipped: z.array(z.string()),
        actor: z.string().nullable(),
      }),
    },
  );
  const kept =
    outcome.kept.length === 0
      ? "It starts from the beginning."
      : `Already done and kept: ${outcome.kept.join(", ")}.`;
  const skipped =
    outcome.skipped.length === 0
      ? ""
      : ` May already have been sent, so not sent again: ${outcome.skipped.join(", ")}.`;
  const result =
    outcome.actor === null
      ? `Follow it with \`/staff actions show action:${id}\`.`
      : `<@${outcome.actor}> gets the result by DM; staff can follow it with \`/staff actions show action:${id}\`.`;
  return `${ref} is queued again. ${kept}${skipped} ${result}`;
}

export const retryFailedAction = defineAction({
  kind: "admin.retry",
  input: commandInput,
  run: (ctx, input) => retry(ctx, input.action),
});

export const retryPressAction = defineAction({
  kind: "admin.retry-press",
  input: retryPressInput,
  reportsSuccess: true,
  async run(ctx, { args: [id, retries], messageId }) {
    const reply = await retry(ctx, id, retries);
    const channelId = ctx.config.channels.error;
    if (channelId === undefined) return reply;
    await ctx.step(
      "post",
      () =>
        ctx.discord.editMessage(
          channelId,
          messageId,
          retriedPost(id, retries, ctx.action.actorDiscordUserId),
        ),
      {
        label: "Error channel post marked as retried",
        required: false,
        remedy: `The retry is queued; follow it with \`/staff actions show action:${id}\`.`,
      },
    );
    return reply;
  },
});

export const pruneAction = defineAction({
  kind: "admin.prune",
  input: z.object({}),
  async run(ctx) {
    const before = new Date(ctx.clock.now().getTime() - PRUNE_AFTER_MS);
    const deleted = await ctx.commit(
      "prune",
      (tx) => pruneActions(tx, before),
      { label: "Old actions deleted", result: z.number() },
    );
    return `Deleted ${deleted} actions that ended over 90 days ago.`;
  },
});

export async function submitPrune(app: App): Promise<void> {
  const day = app.clock.now().toISOString().slice(0, 10);
  await app.actions.submit(
    pruneAction.kind,
    {},
    { source: "system", dedupeKey: `prune:${day}` },
  );
}

const sectionsSchema = z.array(
  z.object({
    heading: z.string(),
    lines: z.array(z.string()).readonly(),
    more: z.boolean(),
    actions: z.array(z.number()).readonly().default([]),
  }),
);

export const digestAction = defineAction({
  kind: "admin.digest",
  input: z.object({ day: z.string() }),
  async run(ctx, input) {
    const sections = await ctx.step(
      "read",
      () => digestSections(ctx.db, ctx.clock.now()),
      { label: "Waiting work read", result: sectionsSchema },
    );
    const incident = digestIncident(input.day, sections);
    if (incident === undefined) return "Nothing is waiting on anyone.";
    if (!ctx.incidents.status().configured) {
      return `${incident.title}\n\n${incident.body ?? ""}`;
    }
    await ctx.step(
      "post",
      async () => {
        ctx.incidents.report(incident);
      },
      {
        label: "Summary handed to the error channel",
        mode: "once",
        required: false,
        remedy: "The summary is on this action's report. Nothing more to do.",
      },
    );
    return `${incident.title}\n\n${incident.body ?? ""}`;
  },
});

export async function submitDigest(app: App): Promise<void> {
  const day = app.clock.now().toISOString().slice(0, 10);
  await app.actions.submit(
    digestAction.kind,
    { day },
    { source: "system", dedupeKey: `digest:${day}` },
  );
}
