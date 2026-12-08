import { z } from "zod";
import type { Message } from "../discord/port.ts";
import { discordReason } from "../discord/replies.ts";
import type { Classified } from "./errors.ts";
import type { ItemSummary } from "./item-summary.ts";
import type { ActionStatus } from "./machine.ts";
import type { Steps } from "./steps.ts";

export const itemProblem = z.object({
  key: z.string(),
  label: z.string(),
  status: z.enum(["FAILED", "WARNED"]),
  note: z.string(),
});

export type ItemProblem = z.infer<typeof itemProblem>;

export const reportSchema = z.object({
  headline: z.string(),
  lines: z.array(z.string()),
  problems: z.array(itemProblem).optional(),
});

export interface Report {
  readonly headline: string;
  readonly lines: readonly string[];
  readonly problems?: readonly ItemProblem[] | undefined;
}

export const QUIET: Pick<Message, "allowed_mentions"> = {
  allowed_mentions: { parse: [] },
};

export const INLINE_PROBLEMS = 20;

export const MESSAGE_LIMIT = 2000;

export const PROBLEMS_FILE = "problems.csv";

export const MAY_NOT_HAVE_BEEN_DELIVERED = "may not have been delivered.";

export const MAY_HAVE_BEEN_SAVED =
  "may have been saved; the database did not confirm it. Check before trying again.";

export const MAY_NOT_HAVE_BEEN_DONE =
  "may or may not have been done; it did not complete before I stopped retrying.";

export const STOPPED_RETRYING =
  "Discord or the database did not respond, and I stopped retrying.";

export function failureMessage(classified: Classified, ref: string): string {
  if (classified.kind === "user") return classified.message;
  if (classified.kind === "permanent") return discordReason(classified.discord);
  if (classified.kind === "bug") return `Unexpected error, ref ${ref}.`;
  if (classified.kind === "rate_limited") {
    return `Discord kept rate-limiting this action for over an hour, so I stopped. (ref ${ref})`;
  }
  return `${STOPPED_RETRYING} (ref ${ref})`;
}

export function buildReport(options: {
  readonly status: ActionStatus;
  readonly headline: string | undefined;
  readonly steps: Steps;
}): Report {
  const { status, steps } = options;
  const lines: string[] = [];
  const problems: ItemProblem[] = [];
  for (const step of Object.values(steps)) {
    if (step.status !== "started" && step.status !== "unknown" && step.items) {
      lines.push(`${step.label}: ${counts(step.items)}`);
      if (step.status === "failed") lines.push(`Stopped: ${step.reason}`);
      problems.push(...step.items.problems);
      continue;
    }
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
  const changed = Object.values(steps).some(
    (step) =>
      step.status !== "failed" ||
      (step.items !== undefined && step.items.done + step.items.warned > 0),
  );
  if (status === "FAILED" && !changed) lines.push("Nothing was changed.");
  const fallback = status === "FAILED" ? "Not finished." : "Done.";
  const headline = options.headline ?? fallback;
  return problems.length === 0
    ? { headline, lines }
    : { headline, lines, problems };
}

function counts(summary: ItemSummary): string {
  const parts = [`${summary.done} of ${summary.total} done`];
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.warned > 0) {
    parts.push(`${summary.warned} ${MAY_NOT_HAVE_BEEN_DELIVERED}`);
  }
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
  const text = parts.join(", ");
  return text.endsWith(".") ? text : `${text}.`;
}

export type CsvCell = string | number | null;

const csvField = (raw: CsvCell) => {
  if (raw === null) return "";
  if (typeof raw === "number") return String(raw);
  const value = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
};

export const toCsv = (rows: readonly (readonly CsvCell[])[]): string =>
  rows.map((row) => row.map(csvField).join(",")).join("\n");

export function problemsCsv(problems: readonly ItemProblem[]): string {
  const rows = problems.map((p) => [p.key, p.label, p.status, p.note]);
  return toCsv([["key", "label", "status", "note"], ...rows]);
}

export const clip = (text: string, limit = MESSAGE_LIMIT) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;

const moreLine = (more: number) => `…and ${more} more in ${PROBLEMS_FILE}.`;

export function renderReport(report: Report, limit = MESSAGE_LIMIT): Message {
  const problems = report.problems ?? [];
  const room =
    limit - (problems.length > 0 ? 1 + moreLine(problems.length).length : 0);
  let content = clip([report.headline, ...report.lines].join("\n"), room);
  let shown = 0;
  for (const problem of problems.slice(0, INLINE_PROBLEMS)) {
    const line = `\n- ${problem.label}: ${problem.note}`;
    const rest = problems.length - shown - 1;
    const footer = rest > 0 ? 1 + moreLine(rest).length : 0;
    if (content.length + line.length + footer > limit) break;
    content += line;
    shown += 1;
  }
  const more = problems.length - shown;
  if (more > 0) content += `\n${moreLine(more)}`;
  const message = { content, ...QUIET };
  if (more <= 0) return message;
  return {
    ...message,
    files: [{ name: PROBLEMS_FILE, content: problemsCsv(problems) }],
  };
}
