import type { Db } from "../db/client.ts";
import {
  deliverReport,
  progressReporter,
  reportTargets,
  type Notes,
} from "./delivery.ts";
import { classify, errorText, retry } from "./errors.ts";
import { incidentFor } from "./incident.ts";
import { hasItems, writeItems } from "./item-store.ts";
import type { ActionStatus } from "./machine.ts";
import { MESSAGE_LIMIT } from "../discord/message-parts.ts";
import { causeOf, type Cause } from "./outcome.ts";
import {
  buildReport,
  failureMessage,
  renderReport,
  waitingReason,
  type Report,
} from "./report.ts";
import {
  Cancelled,
  LeaseLost,
  Reschedule,
  StepFailed,
  Stopping,
} from "./interrupts.ts";
import {
  numbered,
  readSteps,
  startRun,
  type ActionDefinition,
  type Run,
  type Services,
  type Steps,
} from "./steps.ts";
import {
  recordDelivery,
  transition,
  type ActionRow,
  type Tx,
} from "./store.ts";
import { unfinishedFanOuts } from "./unfinished.ts";

const withNote = (headline: string, note: string | undefined) =>
  note === undefined ? headline : `${headline} ${note}`;

export const CANCELLED = "Stopped with `/staff actions cancel`.";

const isEmpty = (steps: unknown) =>
  typeof steps === "object" &&
  steps !== null &&
  Object.keys(steps).length === 0;

export const NOT_STARTED_LIMIT_MS = 24 * 60 * 60_000;

export const NOT_STARTED =
  "Not started within a day of being recorded, so it was dropped. Nothing was changed. Run it again if it is still needed.";

export const CANCELLED_BEFORE =
  "Stopped with `/staff actions cancel` before it started. Nothing was changed.";

export interface Execution {
  readonly services: Services;
  readonly definition: ActionDefinition;
  readonly workerId: string;
  readonly stopping: () => boolean;
  readonly queuedAgain?: () => void;
  readonly followUpId?: () => string | undefined;
  readonly notes?: Notes;
  readonly committed?: () => void;
  readonly knows?: (kind: string) => boolean;
  readonly requeued?: (
    steps: Steps,
    runAt: Date,
    delayMs: number,
  ) => Promise<void>;
}

interface Progress {
  readonly report: Steps;
  readonly write: Steps | undefined;
  readonly items?: boolean;
}

type End = {
  readonly status: ActionStatus;
  readonly headline?: string;
  readonly cause?: Cause;
};

const written = (progress: Progress) =>
  progress.write === undefined ? {} : { steps: numbered(progress.write) };

function retriedReport(report: Report, retries: number, ref: string) {
  if (retries === 0) return renderReport(report);
  const intro = `${ref}, which you started, was retried.`;
  const message = renderReport(report, MESSAGE_LIMIT - intro.length - 1);
  return { ...message, content: `${intro}\n${message.content ?? ""}` };
}

async function finish(
  execution: Execution,
  row: ActionRow,
  end: End,
  progress: Progress,
  failure: { readonly attempts: number; readonly lastError: string | null },
): Promise<undefined> {
  const { services, workerId, definition } = execution;
  const { status } = end;
  const headline = end.headline;
  const mayHaveItems =
    definition.bulk ||
    row.attempts > 0 ||
    row.retries > 0 ||
    progress.items === true;
  const unfinished =
    status === "FAILED" && mayHaveItems
      ? await unfinishedFanOuts(services.db, row.id, progress.report)
      : { steps: {}, settle: [] };
  const steps = { ...progress.report, ...unfinished.steps };
  const ref = `A-${row.id}`;
  const { cause } = end;
  const report = buildReport({ status, headline, steps, cause, ref });
  const message = retriedReport(report, row.retries, ref);
  const now = services.clock.now();
  const followUpId = execution.followUpId?.() ?? execution.notes?.get(row.id);
  const targets = reportTargets(
    row,
    status,
    now,
    definition.bulk || definition.reportsSuccess || followUpId !== undefined,
  );
  const planned = targets[0] ?? null;
  const close = (db: Db | Tx) =>
    transition(db, {
      id: row.id,
      from: "RUNNING",
      to: status,
      fence: { workerId, attempts: row.attempts },
      set: {
        ...written(progress),
        ...failure,
        report,
        reportDeliveredVia: planned,
        finishedAt: now,
        leaseUntil: null,
        replyToken: null,
      },
    });
  const ended =
    unfinished.settle.length === 0
      ? await close(services.db)
      : await services.db.transaction(async (tx) => {
          const done = await close(tx);
          if (done) await writeItems(tx, row.id, unfinished.settle, now);
          return done;
        });
  if (!ended) {
    services.log.warn({ ref }, "Lease lost before the action ended");
    return undefined;
  }
  const via = await deliverReport(services, row, targets, message, followUpId);
  if (via !== planned) await recordDelivery(services.db, row.id, via);
  try {
    const incident = incidentFor({
      row,
      status,
      report,
      steps,
      bulk: definition.bulk,
      via,
      content: message.content ?? "",
      attached: message.files !== undefined,
      describe: () => definition.describe(row.payload),
    });
    if (incident !== undefined) services.incidents.report(incident);
  } catch (error) {
    services.log.error(
      { err: error, ref },
      "Incident for the action not built",
    );
  }
  if (status !== "SUCCEEDED" && via === null) {
    const details = { ref, kind: row.kind, status, report: message.content };
    services.log.error(
      details,
      "Action did not succeed and its report was not delivered",
    );
  }
  return undefined;
}

async function requeue(
  { services, workerId, requeued, queuedAgain }: Execution,
  row: ActionRow,
  progress: Progress,
  set: { attempts: number; runAt: Date; lastError: string | null },
  delayMs: number,
): Promise<Date> {
  const queued = await transition(services.db, {
    id: row.id,
    from: "RUNNING",
    to: "QUEUED",
    fence: { workerId, attempts: row.attempts },
    set: { ...set, ...written(progress), workerId: null, leaseUntil: null },
  });
  if (!queued) return set.runAt;
  queuedAgain?.();
  await requeued?.(progress.report, set.runAt, delayMs);
  return set.runAt;
}

export async function execute(
  execution: Execution,
  row: ActionRow,
): Promise<Date | undefined> {
  const { services, definition } = execution;
  const { log, clock } = services;
  const ref = `A-${row.id}`;
  const { attempts } = row;
  if (attempts >= row.maxAttempts) {
    const headline = withNote(
      `Interrupted ${attempts} times, so I stopped.`,
      definition.interruptedNote,
    );
    const progress = { report: readSteps(row.steps), write: undefined };
    const end = { status: "FAILED", headline, cause: "interrupted" } as const;
    return finish(execution, row, end, progress, {
      attempts,
      lastError: headline,
    });
  }
  const discord = services.discord.as(definition.priority);
  const stale =
    row.retries === 0 &&
    clock.now().getTime() - row.createdAt.getTime() > NOT_STARTED_LIMIT_MS &&
    isEmpty(row.steps);
  if (
    (row.cancelRequestedAt !== null || stale) &&
    Object.keys(readSteps(row.steps)).length === 0 &&
    !(await hasItems(services.db, row.id))
  ) {
    const headline =
      row.cancelRequestedAt === null ? NOT_STARTED : CANCELLED_BEFORE;
    const end = { status: "CANCELLED", headline, cause: "cancelled" } as const;
    const progress = { report: {}, write: undefined };
    return finish(execution, row, end, progress, { attempts, lastError: null });
  }
  const reporter = progressReporter({
    ...services,
    row,
    bulk: definition.bulk,
    ...(execution.notes === undefined ? {} : { notes: execution.notes }),
  });
  const running = {
    ...execution,
    followUpId: reporter.followUpId,
    requeued: reporter.requeued,
  };
  let run: Run;
  try {
    run = startRun({ ...running, discord, row, progress: reporter.report });
  } catch (error) {
    log.error({ err: error, ref }, "The action's steps could not be read");
    const headline = failureMessage({ kind: "bug" });
    const end = { status: "FAILED", headline, cause: "bug" } as const;
    return finish(
      running,
      row,
      end,
      { report: {}, write: undefined },
      {
        attempts,
        lastError: errorText(error),
      },
    );
  }
  const outcome = () => ({
    report: run.steps,
    write: run.certain() ? run.steps : undefined,
    items: run.fannedOut(),
  });
  try {
    const summary = await definition.run(run.ctx, row.payload);
    const end: End = {
      status: run.partial() ? "PARTIAL" : "SUCCEEDED",
      ...(typeof summary === "string" ? { headline: summary } : {}),
    };
    return await finish(running, row, end, outcome(), {
      attempts,
      lastError: null,
    });
  } catch (error) {
    if (error instanceof LeaseLost) {
      log.info({ ref }, "Lease lost; another worker owns the action");
      return undefined;
    }
    if (error instanceof Cancelled) {
      const end = {
        status: "CANCELLED",
        headline: withNote(CANCELLED, definition.interruptedNote),
        cause: "cancelled",
      } as const;
      return finish(running, row, end, outcome(), {
        attempts,
        lastError: null,
      });
    }
    if (error instanceof Reschedule) {
      const runAt = new Date(clock.now().getTime() + error.delayMs);
      const set = { attempts, runAt, lastError: error.message };
      return requeue(running, row, outcome(), set, error.delayMs);
    }
    if (error instanceof Stopping) {
      const set = { attempts, runAt: clock.now(), lastError: null };
      return requeue(running, row, outcome(), set, 0);
    }
    if (error instanceof StepFailed) {
      const headline = withNote(
        `${error.label} did not complete, so I stopped.`,
        definition.interruptedNote,
      );
      const end = {
        status: "FAILED",
        headline,
        cause: error.reason,
      } as const;
      return finish(running, row, end, outcome(), {
        attempts,
        lastError: headline,
      });
    }
    const classified = classify(error);
    if (classified.kind === "bug") log.error({ err: error, ref }, "Bug");
    if (classified.kind !== "bug" && classified.kind !== "user") {
      log.warn({ err: error, ref }, "Action failed; it may be retried");
    }
    const since = row.startedAt ?? row.createdAt;
    const runningFor = clock.now().getTime() - since.getTime();
    const next = retry(classified, attempts, row.maxAttempts, runningFor);
    const lastError = errorText(error);
    if (next.status === "QUEUED") {
      const runAt = new Date(clock.now().getTime() + next.delayMs);
      const set = {
        attempts: next.attempts,
        runAt,
        lastError: waitingReason(classified),
      };
      return requeue(running, row, outcome(), set, next.delayMs);
    }
    const headline =
      classified.kind === "user"
        ? failureMessage(classified)
        : withNote(failureMessage(classified), definition.interruptedNote);
    const end = {
      status: "FAILED",
      headline,
      cause: causeOf(classified),
    } as const;
    const stopped = run.interrupted();
    const report: Steps =
      stopped === undefined
        ? run.steps
        : {
            ...run.steps,
            [stopped.name]: {
              status: "unknown",
              label: stopped.label,
              effect: "retry",
              ...(stopped.remedy === undefined
                ? {}
                : { remedy: stopped.remedy }),
            },
          };
    return finish(
      running,
      row,
      end,
      { ...outcome(), report },
      {
        attempts: next.attempts,
        lastError,
      },
    );
  }
}
