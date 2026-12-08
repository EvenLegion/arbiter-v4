import { classify, retry } from "./errors.ts";
import type { ActionStatus } from "./machine.ts";
import { buildReport, failureMessage, renderReport } from "./report.ts";
import {
  LeaseLost,
  readSteps,
  startRun,
  StepFailed,
  Stopping,
  type ActionDefinition,
  type Run,
  type Services,
  type Steps,
} from "./steps.ts";
import { recordDelivery, transition, type ActionRow } from "./store.ts";

export interface Execution {
  readonly services: Services;
  readonly definition: ActionDefinition;
  readonly workerId: string;
  readonly stopping: () => boolean;
}

interface Progress {
  readonly report: Steps;
  readonly write: Steps | undefined;
}

type End = { readonly status: ActionStatus; readonly headline?: string };

const written = (progress: Progress) =>
  progress.write === undefined ? {} : { steps: progress.write };

type Delivery = "reply" | "followUp";

function delivery(
  row: ActionRow,
  status: ActionStatus,
  now: Date,
): { readonly via: Delivery; readonly token: string } | null {
  const { replyToken: token, replyExpiresAt } = row;
  if (token === null || replyExpiresAt === null || replyExpiresAt <= now) {
    return null;
  }
  if (row.source !== "button") return { via: "reply", token };
  return status === "SUCCEEDED" ? null : { via: "followUp", token };
}

async function send(
  { services }: Execution,
  row: ActionRow,
  target: { readonly via: Delivery; readonly token: string },
  content: string,
): Promise<boolean> {
  try {
    if (target.via === "followUp") {
      const ephemeral = { ephemeral: true };
      await services.discord.followUp(target.token, { content }, ephemeral);
    } else {
      await services.discord.editReply(target.token, { content });
    }
    return true;
  } catch (error) {
    const ref = `A-${row.id}`;
    services.log.warn({ err: error, ref }, "Report not delivered; stored");
    return false;
  }
}

async function finish(
  execution: Execution,
  row: ActionRow,
  end: End,
  progress: Progress,
  failure: { readonly attempts: number; readonly lastError: string | null },
): Promise<undefined> {
  const { services, workerId } = execution;
  const { status } = end;
  const headline = end.headline;
  const report = buildReport({ status, headline, steps: progress.report });
  const text = renderReport(report);
  const target = delivery(row, status, services.clock.now());
  const ended = await transition(services.db, {
    id: row.id,
    from: "RUNNING",
    to: status,
    fence: { workerId, attempts: row.attempts },
    set: {
      ...written(progress),
      ...failure,
      report,
      reportDeliveredVia: target?.via ?? null,
      finishedAt: services.clock.now(),
      leaseUntil: null,
      replyToken: null,
    },
  });
  const ref = `A-${row.id}`;
  if (!ended) {
    services.log.warn({ ref }, "Lease lost before the action ended");
    return undefined;
  }
  const sent = target !== null && (await send(execution, row, target, text));
  if (target !== null && !sent) await recordDelivery(services.db, row.id, null);
  if (status !== "SUCCEEDED" && !sent) {
    const details = { ref, kind: row.kind, status, report: text };
    services.log.error(
      details,
      "Action did not succeed and its report was not delivered",
    );
  }
  return undefined;
}

async function requeue(
  { services, workerId }: Execution,
  row: ActionRow,
  progress: Progress,
  set: { attempts: number; runAt: Date; lastError: string | null },
): Promise<Date> {
  await transition(services.db, {
    id: row.id,
    from: "RUNNING",
    to: "QUEUED",
    fence: { workerId, attempts: row.attempts },
    set: { ...set, ...written(progress), workerId: null, leaseUntil: null },
  });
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
    const headline = `Interrupted ${attempts} times, so I stopped. (ref ${ref})`;
    const progress = { report: readSteps(row.steps), write: undefined };
    const end = { status: "FAILED", headline } as const;
    return finish(execution, row, end, progress, {
      attempts,
      lastError: headline,
    });
  }
  const discord = definition.bulk
    ? services.discord.as("background")
    : services.discord;
  let run: Run;
  try {
    run = startRun({ ...execution, discord, row });
  } catch (error) {
    log.error({ err: error, ref }, "The action's steps could not be read");
    const headline = failureMessage({ kind: "bug" }, ref);
    const end = { status: "FAILED", headline } as const;
    return finish(
      execution,
      row,
      end,
      { report: {}, write: undefined },
      {
        attempts,
        lastError: error instanceof Error ? error.message : String(error),
      },
    );
  }
  const progress = () => ({
    report: run.steps,
    write: run.certain() ? run.steps : undefined,
  });
  try {
    const summary = await definition.run(run.ctx, row.payload);
    const end: End = {
      status: run.partial() ? "PARTIAL" : "SUCCEEDED",
      ...(typeof summary === "string" ? { headline: summary } : {}),
    };
    return await finish(execution, row, end, progress(), {
      attempts,
      lastError: null,
    });
  } catch (error) {
    if (error instanceof LeaseLost) {
      log.info({ ref }, "Lease lost; another worker owns the action");
      return undefined;
    }
    if (error instanceof Stopping) {
      const set = { attempts, runAt: clock.now(), lastError: null };
      return requeue(execution, row, progress(), set);
    }
    if (error instanceof StepFailed) {
      const headline = `Stopped: ${error.label} did not complete.`;
      const end = { status: "FAILED", headline } as const;
      return finish(execution, row, end, progress(), {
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
    const lastError = error instanceof Error ? error.message : String(error);
    if (next.status === "QUEUED") {
      const runAt = new Date(clock.now().getTime() + next.delayMs);
      const set = { attempts: next.attempts, runAt, lastError };
      return requeue(execution, row, progress(), set);
    }
    const headline = failureMessage(classified, ref);
    const end = { status: "FAILED", headline } as const;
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
            },
          };
    return finish(
      execution,
      row,
      end,
      { ...progress(), report },
      {
        attempts: next.attempts,
        lastError,
      },
    );
  }
}
