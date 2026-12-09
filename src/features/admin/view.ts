import { progressSchema } from "../../actions/item-summary.ts";
import {
  buildReport,
  clip,
  MESSAGE_LIMIT,
  QUIET as quiet,
  renderReport,
  reportSchema,
  type Cause,
} from "../../actions/report.ts";
import { actionButtons } from "../../incidents/action-buttons.ts";
import { retryRefusal } from "../../actions/retry.ts";
import { readSteps, type Steps } from "../../actions/steps.ts";
import type { Message } from "../../discord/port.ts";
import type { ItemCounts, Listed, Shown } from "./store.ts";

const HEADER_LIMIT = 600;

const when = (at: Date) => `<t:${Math.floor(at.getTime() / 1000)}:R>`;

const who = (userId: string | null) =>
  userId === null ? "the bot" : `<@${userId}>`;

function progressOf(value: unknown): string {
  const progress = progressSchema.safeParse(value).data;
  if (progress === undefined) return "";
  const { done, failed, warned, skipped, total } = progress;
  return ` · ${done + failed + warned + skipped}/${total}`;
}

export function listView(rows: readonly Listed[]): Message {
  if (rows.length === 0) return { content: "No actions found.", ...quiet };
  const lines = rows.map(
    (row) =>
      `\`A-${row.id}\` ${row.kind} · **${row.status}**${progressOf(row.progress)} · ${who(row.actorDiscordUserId)} ${when(row.createdAt)}`,
  );
  return { content: clip(lines.join("\n")), ...quiet };
}

const DELIVERY: Record<string, string> = {
  reply: "Report: an edit of the caller's reply was attempted.",
  followUp: "Report: a follow-up to the caller was attempted.",
  dm: "Report: a DM to the caller was attempted.",
};

const ENDED_BY: Record<Cause, string> = {
  user: "it was refused.",
  gave_up: "it stopped part-way; the report below says what to check.",
  permission: "I was missing a Discord permission.",
  discord: "Discord refused a step.",
  temporary: "Discord or the database did not respond, and I stopped retrying.",
  rate_limited: "Discord limited how fast I could work for too long.",
  bug: "it hit a bug.",
  interrupted: "it was interrupted too many times.",
  setup: "a setting it needs is missing or wrong.",
  cancelled: "it was cancelled.",
};

const LAST_TRY_LIMIT = 200;

function stepLines(status: Shown["status"], steps: Steps): string[] {
  return Object.entries(steps).flatMap(([name, step]) =>
    step.status === "started" && status === "RUNNING"
      ? [`${step.label}: in progress.`]
      : buildReport({ status, headline: "", steps: { [name]: step } }).lines,
  );
}

function stateLines(row: Shown): string[] {
  const attempt = `attempt ${row.attempts + 1} of ${row.maxAttempts}`;
  const cancel =
    row.cancelRequestedAt === null
      ? `You can wait, or stop it with \`/staff actions cancel action:${row.id}\`.`
      : "It stops at its next checkpoint.";
  const lastTry =
    row.lastError === null
      ? []
      : [`Last stop: ${clip(row.lastError, LAST_TRY_LIMIT)}`];
  if (row.status === "RUNNING") {
    return [`Running now, ${attempt}.`, ...lastTry, cancel];
  }
  if (row.status !== "QUEUED") return [];
  if (row.startedAt === null) {
    return [`Waiting to start ${when(row.runAt)}.`, cancel];
  }
  return [
    `Paused; carries on ${when(row.runAt)} (${attempt}).`,
    ...lastTry,
    cancel,
  ];
}

const settled = (step: Steps[string] | undefined): boolean =>
  step !== undefined && "items" in step && step.items !== undefined;

function itemLines(items: ItemCounts, steps: Steps): string[] {
  return Object.entries(items)
    .filter(([name]) => !settled(steps[name]))
    .map(([name, counts]) => {
      const parts = Object.entries(counts).map(
        ([status, n]) =>
          `${n} ${status === "PENDING" ? "left" : status.toLowerCase()}`,
      );
      return `Items of step \`${name}\`: ${parts.join(", ")}.`;
    });
}

export function showView(row: Shown, items: ItemCounts): Message {
  const ended = row.finishedAt !== null;
  const steps = readSteps(row.steps);
  const report = reportSchema.safeParse(row.report).data;
  const cause = report?.cause;
  const lines = [
    `**A-${row.id}** ${row.kind} · **${row.status}**`,
    `Started by ${who(row.actorDiscordUserId)} ${when(row.createdAt)} from a ${row.source}.`,
    ...itemLines(items, steps),
    ...(row.cancelRequestedAt !== null && !ended
      ? [`Cancel requested ${when(row.cancelRequestedAt)}.`]
      : []),
    ...(ended
      ? [`Failed attempts: ${row.attempts} of ${row.maxAttempts}.`]
      : []),
    ...(row.retries > 0
      ? [
          `Retried ${row.retries === 1 ? "once" : `${row.retries} times`}, last by ${who(row.retriedByDiscordUserId)}.`,
        ]
      : []),
    ...stateLines(row),
    ...(ended && cause !== undefined && row.status !== "SUCCEEDED"
      ? [`How it ended: ${ENDED_BY[cause]}`]
      : []),
    ...(retryRefusal(row, () => true) === undefined
      ? [
          `Staff can restart it with \`/staff actions retry action:${row.id}\`, keeping what it finished.`,
        ]
      : []),
    ...(ended
      ? [
          DELIVERY[row.reportDeliveredVia ?? ""] ??
            "Report: not delivered; it is only here.",
        ]
      : []),
  ];
  if (report === undefined) {
    const done = ended ? [] : stepLines(row.status, steps);
    const body = done.length === 0 ? lines : [...lines, "", ...done];
    return { content: clip(body.join("\n")), ...quiet };
  }
  const header = clip(lines.join("\n"), HEADER_LIMIT);
  const rendered = renderReport(
    { ...report, ref: undefined },
    MESSAGE_LIMIT - header.length - 2,
  );
  return { ...rendered, content: `${header}\n\n${rendered.content ?? ""}` };
}

export function retriedPost(
  id: number,
  retries: number,
  by: string | null,
): Message {
  return {
    content: `Retried by ${who(by)}. The outcome arrives as a new post.`,
    allowed_mentions: { parse: [] },
    components: [actionButtons(id, { pressed: retries })],
  };
}
