import { discordKindOf } from "../discord/replies.ts";
import { z } from "zod";
import { clip, MESSAGE_LIMIT } from "../discord/message-parts.ts";
import type { Message } from "../discord/port.ts";
import { discordReason } from "../discord/replies.ts";
import { type Classified, NOTHING_MORE } from "./errors.ts";
import type { ItemSummary } from "./item-summary.ts";
import { actionStatus } from "../db/schema/index.ts";
import type { ActionStatus } from "./machine.ts";
import {
  CAUSES,
  expectedFailure,
  expectedKind,
  needsAttention,
  partialCause,
  refused,
  retryCanFix,
  type Cause,
} from "./outcome.ts";
import type { StepRecord, Steps } from "./steps.ts";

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
  status: z.enum(actionStatus.enumValues).optional().catch(undefined),
  cause: z.enum(CAUSES).optional().catch(undefined),
  ref: z.string().optional(),
  needsAttention: z.boolean().optional(),
});

export interface Report {
  readonly headline: string;
  readonly lines: readonly string[];
  readonly problems?: readonly ItemProblem[] | undefined;
  readonly status?: ActionStatus | undefined;
  readonly cause?: Cause | undefined;
  readonly ref?: string | undefined;
  readonly needsAttention?: boolean | undefined;
}

export const QUIET: Pick<Message, "allowed_mentions"> = {
  allowed_mentions: { parse: [] },
};

export const INLINE_PROBLEMS = 20;

export const PROBLEMS_FILE = "problems.csv";

export const MAY_NOT_HAVE_BEEN_DELIVERED = "may not have been delivered.";

export const MAY_HAVE_BEEN_SAVED =
  "may have been saved; the database did not confirm it. Check before trying again.";

export const MAY_NOT_HAVE_BEEN_DONE =
  "may or may not have been done; it did not complete before I stopped retrying.";

export const skippedForBug = (bug: string) =>
  `may or may not have been done; it hit a bug (${bug}), so I skipped it.`;

export const GRANT_AND_RERUN = "Give me that permission.";

export const grantAndRetry = (ref: string) =>
  `Staff: give me that permission, then use \`/staff actions retry action:${ref.slice(2)}\`.`;

function remedyOf(step: StepRecord, retry?: string): string | undefined {
  if (expectedFailure(step)) return NOTHING_MORE;
  const problems =
    step.status === "done" && step.items?.skipped === 0
      ? step.items.problems
      : [];
  if (
    problems.length > 0 &&
    problems.every((problem) => expectedKind(discordKindOf(problem.note)))
  ) {
    return NOTHING_MORE;
  }
  if (step.remedy !== undefined) return step.remedy;
  if (step.status !== "failed" || step.kind !== "permission") return undefined;
  return retry === undefined ? GRANT_AND_RERUN : grantAndRetry(retry);
}

const withRemedy = (line: string, step: StepRecord, retry?: string) => {
  const remedy = remedyOf(step, retry);
  return remedy === undefined ? line : `${line} ${remedy}`;
};

export function failureMessage(classified: Classified): string {
  if (classified.kind === "user") return classified.message;
  if (classified.kind === "permanent") return discordReason(classified.discord);
  if (classified.kind === "bug") return "I hit a bug, so I stopped.";
  if (classified.kind === "rate_limited") {
    return "Discord kept rate-limiting this action for over an hour, so I stopped.";
  }
  return "Discord or the database did not respond, and I stopped retrying.";
}

export function waitingReason(classified: Classified): string {
  if (classified.kind === "rate_limited") {
    return "Discord was limiting how fast I could work.";
  }
  if (classified.kind === "transient") {
    return "Discord or the database did not respond.";
  }
  return "I hit an unexpected error.";
}

export function buildReport(options: {
  readonly status: ActionStatus;
  readonly headline: string | undefined;
  readonly steps: Steps;
  readonly cause?: Cause | undefined;
  readonly ref?: string | undefined;
}): Report {
  const { status, steps, ref } = options;
  const cause = options.cause ?? partialCause(status, steps);
  const retry = retryCanFix({ status, cause }) ? ref : undefined;
  const lines: string[] = [];
  const problems: ItemProblem[] = [];
  for (const step of Object.values(steps)) {
    if (step.status !== "started" && step.status !== "unknown" && step.items) {
      lines.push(`${step.label}: ${counts(step.items)}`);
      if (step.status === "failed") lines.push(`Stopped: ${step.reason}`);
      const remedy = remedyOf(step, retry);
      if (remedy !== undefined) lines.push(remedy);
      problems.push(...step.items.problems);
      continue;
    }
    if (step.status === "done" && status !== "SUCCEEDED") {
      lines.push(`${step.label}: done.`);
    }
    if (step.status === "failed") {
      lines.push(
        withRemedy(`${step.label}: not done. ${step.reason}`, step, retry),
      );
    }
    if (step.status === "unknown" && step.effect === "commit") {
      lines.push(
        withRemedy(`${step.label}: ${MAY_HAVE_BEEN_SAVED}`, step, retry),
      );
    } else if (step.status === "unknown" && step.bug !== undefined) {
      lines.push(
        withRemedy(`${step.label}: ${skippedForBug(step.bug)}`, step, retry),
      );
    } else if (step.status === "unknown" && step.effect === "retry") {
      lines.push(
        withRemedy(`${step.label}: ${MAY_NOT_HAVE_BEEN_DONE}`, step, retry),
      );
    } else if (step.status === "unknown" || step.status === "started") {
      lines.push(
        withRemedy(
          `${step.label}: ${MAY_NOT_HAVE_BEEN_DELIVERED}`,
          step,
          retry,
        ),
      );
    }
  }
  const changed = Object.values(steps).some(
    (step) =>
      step.status !== "failed" ||
      (step.items !== undefined && step.items.done + step.items.warned > 0),
  );
  if (status === "FAILED" && !changed) lines.push("Nothing was changed.");
  const fallback =
    status === "FAILED" ? "Not finished." : status === "PARTIAL" ? "" : "Done.";
  const headline = options.headline ?? fallback;
  const outcome = {
    status,
    ...(cause === undefined ? {} : { cause }),
    ...(ref === undefined ? {} : { ref }),
    needsAttention: needsAttention(status, cause, steps),
  };
  return problems.length === 0
    ? { headline, lines, ...outcome }
    : { headline, lines, problems, ...outcome };
}

function counts(summary: ItemSummary): string {
  const parts = [`${summary.done} of ${summary.total} done`];
  if (summary.failed > 0) parts.push(`${summary.failed} failed`);
  if (summary.warned > 0) {
    parts.push(`${summary.warned} with a warning (see below)`);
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

const moreLine = (more: number) => `…and ${more} more in ${PROBLEMS_FILE}.`;

const OPENING: Partial<Record<ActionStatus, string>> = {
  PARTIAL: "**Partly done.**",
  FAILED: "**Failed.**",
  CANCELLED: "**Cancelled.**",
};

export const referenceLine = (ref: string) =>
  `Reference ${ref}. Staff can see details with \`/staff actions show action:${ref.slice(2)}\`.`;

function framing(report: Report) {
  const opening =
    report.status === undefined || refused(report)
      ? undefined
      : OPENING[report.status];
  const headline =
    opening === undefined
      ? report.headline
      : `${opening} ${report.headline}`.trimEnd();
  const reference =
    opening === undefined || report.ref === undefined
      ? undefined
      : referenceLine(report.ref);
  return { headline, reference };
}

export function renderReport(report: Report, limit = MESSAGE_LIMIT): Message {
  const { headline, reference } = framing(report);
  const footer = reference === undefined ? 0 : 1 + reference.length;
  const problems = report.problems ?? [];
  const room =
    limit -
    footer -
    (problems.length > 0 ? 1 + moreLine(problems.length).length : 0);
  let content = clip([headline, ...report.lines].join("\n"), room);
  let shown = 0;
  for (const problem of problems.slice(0, INLINE_PROBLEMS)) {
    const line = `\n- ${problem.label}: ${problem.note}`;
    const rest = problems.length - shown - 1;
    const more = rest > 0 ? 1 + moreLine(rest).length : 0;
    if (content.length + line.length + more + footer > limit) break;
    content += line;
    shown += 1;
  }
  const more = problems.length - shown;
  if (more > 0) content += `\n${moreLine(more)}`;
  if (reference !== undefined) content += `\n${reference}`;
  const message = { content, ...QUIET };
  if (more <= 0) return message;
  return {
    ...message,
    files: [{ name: PROBLEMS_FILE, content: problemsCsv(problems) }],
  };
}
