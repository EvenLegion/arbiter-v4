import type { Via } from "./delivery.ts";
import type { Classified } from "./errors.ts";
import type { ActionStatus } from "./machine.ts";
import type { Report } from "./report.ts";
import type { StepRecord, Steps } from "./steps.ts";
import type { ActionRow } from "./store.ts";

export const CAUSES = [
  "user",
  "gave_up",
  "permission",
  "discord",
  "temporary",
  "rate_limited",
  "bug",
  "interrupted",
  "setup",
  "cancelled",
] as const;

export type Cause = (typeof CAUSES)[number];

interface CauseRule {
  readonly refusal: boolean;
  readonly retryable: boolean;
  readonly postedApart: boolean;
  readonly incident: string;
  readonly show: string;
}

const RULES: Record<Cause, CauseRule> = {
  user: {
    refusal: true,
    retryable: false,
    postedApart: false,
    incident: "A refusal: the request could not be done as asked.",
    show: "it was refused.",
  },
  gave_up: {
    refusal: false,
    retryable: false,
    postedApart: false,
    incident: "It gave up; its report says what was done and what to check.",
    show: "it stopped part-way; the report below says what to check.",
  },
  permission: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "I am missing a Discord permission.",
    show: "I was missing a Discord permission.",
  },
  discord: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "Discord refused a request.",
    show: "Discord refused a step.",
  },
  temporary: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident:
      "Discord or the database did not respond, and I stopped retrying.",
    show: "Discord or the database did not respond, and I stopped retrying.",
  },
  rate_limited: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "Discord kept rate-limiting it for over an hour.",
    show: "Discord limited how fast I could work for too long.",
  },
  bug: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "I hit a bug.",
    show: "it hit a bug.",
  },
  interrupted: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "It was interrupted too many times.",
    show: "it was interrupted too many times.",
  },
  setup: {
    refusal: true,
    retryable: false,
    postedApart: true,
    incident: "A setting or a Discord role or channel is missing.",
    show: "a setting it needs is missing or wrong.",
  },
  cancelled: {
    refusal: false,
    retryable: true,
    postedApart: false,
    incident: "It was cancelled before it finished.",
    show: "it was cancelled.",
  },
};

export const causeWords = (cause: Cause): string => RULES[cause].incident;

export const endedBy = (cause: Cause): string => RULES[cause].show;

export function causeOf(classified: Classified): Cause {
  if (classified.kind === "user") {
    if (classified.gaveUp === true) return "gave_up";
    return classified.setup === true ? "setup" : "user";
  }
  if (classified.kind === "permanent") {
    return classified.discord === "permission" ? "permission" : "discord";
  }
  if (classified.kind === "transient") return "temporary";
  return classified.kind;
}

export function recordCause(step: StepRecord): Cause | undefined {
  if (step.status !== "failed" || step.kind === undefined) return undefined;
  if (step.kind === "permission") return "permission";
  return step.kind === "rate_limited" ? "rate_limited" : "discord";
}

export const EXPECTED_DISCORD: readonly string[] = [
  "cannot_dm",
  "unknown_member",
];

export const expectedKind = (kind: string | undefined): boolean =>
  EXPECTED_DISCORD.includes(kind ?? "");

export const expectedFailure = (step: StepRecord): boolean =>
  step.status === "failed" &&
  step.items === undefined &&
  expectedKind(step.kind);

export const itemProblems = (step: StepRecord): boolean =>
  step.status !== "started" &&
  step.status !== "unknown" &&
  step.items !== undefined &&
  step.items.failed + step.items.warned > 0;

const unresolved = (step: StepRecord): boolean => {
  if (step.status === "started" || step.status === "unknown") return true;
  if (step.status === "done") return itemProblems(step);
  return !expectedFailure(step);
};

export function partialCause(
  status: ActionStatus,
  steps: Steps,
): Cause | undefined {
  if (status !== "PARTIAL") return undefined;
  const causes = new Set(
    Object.values(steps).filter(unresolved).map(recordCause),
  );
  const [only] = causes;
  return causes.size === 1 ? only : undefined;
}

interface Ended {
  readonly status?: ActionStatus | undefined;
  readonly cause?: Cause | undefined;
}

export const refused = ({ status, cause }: Ended): boolean =>
  status === "FAILED" && cause !== undefined && RULES[cause].refusal;

export const retryCanFix = ({ status, cause }: Ended): boolean =>
  status === "FAILED" && cause !== undefined && RULES[cause].retryable;

export function needsAttention(
  status: ActionStatus,
  cause: Cause | undefined,
  steps: Steps,
): boolean {
  if (status === "FAILED") return !refused({ status, cause });
  if (status !== "PARTIAL") return false;
  return Object.values(steps).some(unresolved);
}

type Caller = Pick<ActionRow, "source" | "actorDiscordUserId">;

export const hasCaller = (row: Caller): boolean =>
  row.actorDiscordUserId !== null &&
  row.source !== "event" &&
  row.source !== "system";

export const bulkProblems = (steps: Steps): boolean =>
  Object.values(steps).some(itemProblems);

export function errorChannelHears(options: {
  readonly row: Caller & Pick<ActionRow, "retries">;
  readonly status: ActionStatus;
  readonly report: Pick<Report, "cause" | "needsAttention">;
  readonly steps: Steps;
  readonly bulk: boolean;
  readonly via: Via | null;
}): boolean {
  const { row, status, report, steps, bulk, via } = options;
  const { cause } = report;
  if (cause !== undefined && RULES[cause].postedApart) return false;
  const told = hasCaller(row) && via !== null;
  if (row.retries > 0) return true;
  if (bulk && bulkProblems(steps)) return true;
  if (status === "FAILED") return !refused({ status, cause }) || !told;
  if (status === "PARTIAL") {
    return report.needsAttention !== false || !told || bulk;
  }
  return status === "CANCELLED" && !told;
}
