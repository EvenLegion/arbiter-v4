import { actionButtons } from "../incidents/action-buttons.ts";
import type { Incident } from "../incidents/render.ts";
import type { Via } from "./delivery.ts";
import type { ActionStatus } from "./machine.ts";
import { retryRefusal } from "./retry.ts";
import { EXPECTED_DISCORD, type Cause, type Report } from "./report.ts";
import type { StepRecord, Steps } from "./steps.ts";
import type { ActionRow } from "./store.ts";

const ENDED: Record<ActionStatus, string> = {
  QUEUED: "was queued",
  RUNNING: "is running",
  FAILED: "failed",
  PARTIAL: "was partly done",
  SUCCEEDED: "succeeded",
  CANCELLED: "was cancelled",
};

const CAUSE_WORDS: Record<Cause, string> = {
  user: "A refusal: the request could not be done as asked.",
  gave_up: "It gave up; its report says what was done and what to check.",
  permission: "I am missing a Discord permission.",
  discord: "Discord refused a request.",
  temporary: "Discord or the database did not respond, and I stopped retrying.",
  rate_limited: "Discord kept rate-limiting it for over an hour.",
  bug: "I hit a bug.",
  interrupted: "It was interrupted too many times.",
  setup: "A setting or a Discord role or channel is missing.",
  cancelled: "It was cancelled before it finished.",
};

type Ended = Pick<
  ActionRow,
  | "id"
  | "kind"
  | "source"
  | "actorDiscordUserId"
  | "retries"
  | "attempts"
  | "maxAttempts"
>;

const hasCaller = (row: Ended) =>
  row.actorDiscordUserId !== null &&
  row.source !== "event" &&
  row.source !== "system";

const itemProblems = (step: StepRecord) =>
  step.status !== "started" &&
  step.status !== "unknown" &&
  step.items !== undefined &&
  step.items.failed + step.items.warned > 0;

const bulkProblems = (steps: Steps) => Object.values(steps).some(itemProblems);

export function shouldPost(options: {
  readonly row: Ended;
  readonly status: ActionStatus;
  readonly report: Report;
  readonly steps: Steps;
  readonly bulk: boolean;
  readonly via: Via | null;
}): boolean {
  const { row, status, report, steps, bulk, via } = options;
  if (report.cause === "setup") return false;
  const told = hasCaller(row) && via !== null;
  if (row.retries > 0) return true;
  if (bulk && bulkProblems(steps)) return true;
  if (status === "FAILED") return report.cause !== "user" || !told;
  if (status === "PARTIAL") {
    return report.needsAttention !== false || !told || bulk;
  }
  return status === "CANCELLED" && !told;
}

const isProblem = (step: StepRecord) =>
  step.status !== "done" || itemProblems(step);

const expected = (step: StepRecord) =>
  step.status === "failed" &&
  step.items === undefined &&
  EXPECTED_DISCORD.includes(step.kind ?? "");

export function incidentFor(options: {
  readonly row: Ended;
  readonly status: ActionStatus;
  readonly report: Report;
  readonly steps: Steps;
  readonly bulk: boolean;
  readonly via: Via | null;
  readonly content: string;
  readonly attached: boolean;
  readonly describe: () => string | undefined;
}): Incident | undefined {
  if (!shouldPost(options)) return undefined;
  const { row, status, report, steps, via, content } = options;
  const ref = `A-${row.id}`;
  const entries = Object.entries(steps).filter(([, record]) =>
    isProblem(record),
  );
  const [stepKey, step] =
    entries.find(([, record]) => !expected(record)) ?? entries[0] ?? [];
  const caller = hasCaller(row);
  const reason = step?.status === "failed" ? step.kind : step?.status;
  const key =
    row.retries > 0
      ? `action:${ref}:${row.retries}`
      : caller
        ? `action:${ref}`
        : `${row.kind}:${stepKey ?? "-"}:${reason ?? report.cause ?? "-"}`;
  const warned = status === "SUCCEEDED" && bulkProblems(steps);
  const severity =
    status === "FAILED"
      ? "error"
      : status === "SUCCEEDED" && !warned
        ? "info"
        : "warning";
  const retried =
    row.retries === 0
      ? ""
      : ` after ${row.retries === 1 ? "a retry" : `${row.retries} retries`}`;
  const untold =
    caller && via === null && status !== "SUCCEEDED"
      ? "The caller could not be told."
      : "";
  const restart =
    retryRefusal({ kind: row.kind, status, report, steps }, () => true) ===
    undefined
      ? `Staff can restart it with \`/staff actions retry action:${row.id}\`, keeping what it finished.`
      : "";
  const retryable = restart !== "";
  const todo = [untold, restart].filter((line) => line !== "").join(" ");
  const problems = report.problems ?? [];
  return {
    key,
    severity,
    title: `${caller ? `${ref} ` : ""}${row.kind} ${warned ? "succeeded with warnings" : ENDED[status]}${retried}`,
    body: content,
    triggeredBy: caller
      ? `<@${row.actorDiscordUserId ?? ""}>`
      : (options.describe() ??
        `${row.source === "event" ? "A Discord event" : "The bot itself"} (${row.kind})`),
    ref,
    ...(step === undefined ? {} : { step: step.label }),
    ...(report.cause === undefined ? {} : { cause: CAUSE_WORDS[report.cause] }),
    attempts: `${Math.min(row.attempts + 1, row.maxAttempts)} of ${row.maxAttempts}`,
    ...(todo === "" ? {} : { todo }),
    nonce:
      row.retries === 0 ? `${ref}:incident` : `${ref}:incident:${row.retries}`,
    ...(options.attached && problems.length > 0 ? { problems } : {}),
    components: [
      actionButtons(row.id, retryable ? { offered: row.retries } : undefined),
    ],
  };
}
