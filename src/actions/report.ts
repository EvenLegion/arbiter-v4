import { discordReason } from "../discord/replies.ts";
import type { Classified } from "./errors.ts";
import type { ActionStatus } from "./machine.ts";
import type { Steps } from "./steps.ts";

export interface Report {
  readonly headline: string;
  readonly lines: readonly string[];
}

export const MAY_NOT_HAVE_BEEN_DELIVERED = "may not have been delivered.";

export const MAY_HAVE_BEEN_SAVED =
  "may have been saved; the database did not confirm it. Check before trying again.";

export const MAY_NOT_HAVE_BEEN_DONE =
  "may or may not have been done; it did not complete before I stopped retrying.";

export function failureMessage(classified: Classified, ref: string): string {
  if (classified.kind === "user") return classified.message;
  if (classified.kind === "permanent") return discordReason(classified.discord);
  if (classified.kind === "bug") return `Unexpected error, ref ${ref}.`;
  if (classified.kind === "rate_limited") {
    return `Discord kept rate-limiting this action for over an hour, so I stopped. (ref ${ref})`;
  }
  return `Discord or the database did not respond, and I stopped retrying. (ref ${ref})`;
}

export function buildReport(options: {
  readonly status: ActionStatus;
  readonly headline: string | undefined;
  readonly steps: Steps;
}): Report {
  const { status, steps } = options;
  const lines: string[] = [];
  for (const step of Object.values(steps)) {
    if (step.status === "done" && status !== "SUCCEEDED") {
      lines.push(`${step.label}: done.`);
    }
    if (step.status === "failed") {
      lines.push(`${step.label}: not done. ${step.reason}`);
    }
    if (step.status === "unknown" && step.effect === "commit") {
      lines.push(`${step.label}: ${MAY_HAVE_BEEN_SAVED}`);
    } else if (step.status === "unknown" && step.effect === "retry") {
      lines.push(`${step.label}: ${MAY_NOT_HAVE_BEEN_DONE}`);
    } else if (step.status === "unknown" || step.status === "started") {
      lines.push(`${step.label}: ${MAY_NOT_HAVE_BEEN_DELIVERED}`);
    }
  }
  const changed = Object.values(steps).some((step) => step.status !== "failed");
  if (status === "FAILED" && !changed) lines.push("Nothing was changed.");
  const fallback = status === "FAILED" ? "Not finished." : "Done.";
  return { headline: options.headline ?? fallback, lines };
}

export function renderReport(report: Report): string {
  return [report.headline, ...report.lines].join("\n");
}
