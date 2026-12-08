import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction } from "../../actions/steps.ts";
import { pruneActions, requestCancel } from "../../actions/store.ts";
import type { App } from "../../app.ts";

const DAY_MS = 24 * 60 * 60_000;

export const PRUNE_AFTER_MS = 90 * DAY_MS;

export const PRUNE_EVERY_MS = DAY_MS;

export const cancelAction = defineAction({
  kind: "admin.cancel",
  input: z.object({ action: z.number().int().positive() }),
  async run(ctx, input) {
    const ref = `A-${input.action}`;
    const status = await ctx.commit(
      "cancel",
      async (tx) => {
        const found = await requestCancel(tx, input.action, ctx.clock.now());
        if (found === undefined) {
          throw new UserError(
            `${ref} is not queued or running, so there is nothing to cancel. Check it with \`/staff actions show\`.`,
          );
        }
        return found;
      },
      { label: "Cancel requested", result: z.enum(["QUEUED", "RUNNING"]) },
    );
    return status === "QUEUED"
      ? `${ref} is cancelled and will not start. Its report will say so.`
      : `${ref} will stop at its next checkpoint: its next step, or within 15 seconds in a bulk run. Its report will say what was done.`;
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
  await app.actions
    .submit(
      pruneAction.kind,
      {},
      { source: "system", dedupeKey: `prune:${day}` },
    )
    .catch((error: unknown) => {
      app.log.error(
        { err: error },
        "The daily prune was not recorded; the next one deletes the same rows",
      );
    });
}
