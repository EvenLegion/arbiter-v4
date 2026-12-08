import type { Paused } from "../discord/outbound-queue.ts";
import type { Incident } from "./render.ts";

const REFUSED: Record<number, string> = {
  401: "my token was refused",
  403: "missing permission",
  429: "rate limited",
};

export function pausedIncident(paused: Paused): Incident {
  const until = Math.floor(paused.until.getTime() / 1000);
  const why = REFUSED[paused.commonest] ?? "refused";
  return {
    key: "queue-paused",
    severity: "warning",
    title: "I paused background work",
    body: `Background work is paused until <t:${until}:t>: Discord refused ${paused.refused} requests in a minute (${why}). Bulk runs, member updates and other background Discord calls wait until then; replies to people still go out.`,
    todo:
      paused.commonest === 429
        ? "Wait until the time above; the work then carries on by itself."
        : "Check the reports of running bulk actions in `/staff actions list` for the refused step. A role above mine or a missing permission is the usual cause.",
  };
}
