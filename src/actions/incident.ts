import { actionButtons } from "../incidents/action-buttons.ts";
import type { Incident } from "../incidents/render.ts";
import type { Via } from "./delivery.ts";
import type { ActionStatus } from "./machine.ts";
import {
  bulkProblems,
  causeWords,
  errorChannelHears,
  expectedFailure,
  hasCaller,
  itemProblems,
} from "./outcome.ts";
import type { Report } from "./report.ts";
import { restartLine } from "./retry.ts";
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

const isProblem = (step: StepRecord) =>
  step.status !== "done" || itemProblems(step);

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
  if (!errorChannelHears(options)) return undefined;
  const { row, status, report, steps, via, content } = options;
  const ref = `A-${row.id}`;
  const entries = Object.entries(steps).filter(([, record]) =>
    isProblem(record),
  );
  const [stepKey, step] =
    entries.find(([, record]) => !expectedFailure(record)) ?? entries[0] ?? [];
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
  const restart = restartLine({
    id: row.id,
    kind: row.kind,
    status,
    report,
    steps,
  });
  const retryable = restart !== undefined;
  const todo = [untold, restart ?? ""].filter((line) => line !== "").join(" ");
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
    ...(report.cause === undefined ? {} : { cause: causeWords(report.cause) }),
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
