import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { action, actionItem } from "../db/schema/index.ts";
import type { ActionStatus } from "./machine.ts";
import { retryCanFix } from "./outcome.ts";
import { reportSchema } from "./report.ts";
import {
  numbered,
  readSteps,
  stepsReadable,
  type StepRecord,
  type Steps,
} from "./steps.ts";
import { transition, type Tx } from "./store.ts";

export type RetryRefusal =
  | { readonly reason: "missing" }
  | { readonly reason: "not_failed"; readonly status: ActionStatus }
  | { readonly reason: "refused" }
  | { readonly reason: "no_cause" }
  | { readonly reason: "unreadable" }
  | { readonly reason: "unknown_delivery"; readonly label: string }
  | { readonly reason: "unknown_kind"; readonly kind: string }
  | { readonly reason: "held"; readonly holder: number }
  | { readonly reason: "retried"; readonly status: ActionStatus };

const uncertainOnce = (record: StepRecord): boolean =>
  record.status === "started" ||
  (record.status === "unknown" && record.effect === undefined);

export const keptOnRetry = (record: StepRecord): boolean =>
  record.status === "done" || uncertainOnce(record);

export interface Retryable {
  readonly kind: string;
  readonly status: ActionStatus;
  readonly report: unknown;
  readonly steps: unknown;
}

export function retryRefusal(
  row: Retryable,
  knows: (kind: string) => boolean,
): RetryRefusal | undefined {
  if (row.status !== "FAILED")
    return { reason: "not_failed", status: row.status };
  const cause = reportSchema.safeParse(row.report).data?.cause;
  if (cause === undefined) return { reason: "no_cause" };
  if (!retryCanFix({ status: row.status, cause })) return { reason: "refused" };
  if (!stepsReadable(row.steps)) return { reason: "unreadable" };
  const blocking = Object.values(readSteps(row.steps)).find(
    (record) =>
      uncertainOnce(record) &&
      !("optional" in record && record.optional === true),
  );
  if (blocking !== undefined) {
    return { reason: "unknown_delivery", label: blocking.label };
  }
  if (!knows(row.kind)) return { reason: "unknown_kind", kind: row.kind };
  return undefined;
}

export const restartLine = (row: Retryable & { readonly id: number }) =>
  retryRefusal(row, () => true) === undefined
    ? `Staff can restart it with \`/staff actions retry action:${row.id}\`, keeping what it finished.`
    : undefined;

export function keptSteps(steps: unknown): Steps {
  return Object.fromEntries(
    Object.entries(readSteps(steps)).filter(([, record]) =>
      keptOnRetry(record),
    ),
  );
}

export interface Retried {
  readonly id: number;
  readonly kept: Steps;
  readonly actor: string | null;
}

export async function retryAction(
  tx: Tx,
  request: {
    readonly id: number;
    readonly by: string;
    readonly now: Date;
    readonly knows: (kind: string) => boolean;
    readonly retries?: number;
  },
): Promise<Retried | RetryRefusal> {
  const [row] = await tx
    .select()
    .from(action)
    .where(eq(action.id, request.id))
    .for("update");
  if (row === undefined) return { reason: "missing" };
  if (request.retries !== undefined && request.retries !== row.retries) {
    return { reason: "retried", status: row.status };
  }
  const refusal = retryRefusal(row, request.knows);
  if (refusal !== undefined) return refusal;
  if (row.singletonKey !== null) {
    const [holder] = await tx
      .select({ id: action.id })
      .from(action)
      .where(
        and(
          eq(action.singletonKey, row.singletonKey),
          inArray(action.status, ["QUEUED", "RUNNING"]),
        ),
      );
    if (holder !== undefined) return { reason: "held", holder: holder.id };
  }
  const kept = keptSteps(row.steps);
  const moved = await transition(tx, {
    id: row.id,
    from: "FAILED",
    to: "QUEUED",
    set: {
      steps: numbered(kept),
      attempts: 0,
      runAt: request.now,
      startedAt: null,
      finishedAt: null,
      cancelRequestedAt: null,
      lastError: null,
      leaseUntil: null,
      workerId: null,
      progress: null,
      report: null,
      reportDeliveredVia: null,
      retries: row.retries + 1,
      retriedByDiscordUserId: request.by,
    },
  });
  if (!moved) return { reason: "not_failed", status: row.status };
  await tx
    .update(actionItem)
    .set({ status: "PENDING", note: null, attempts: 0 })
    .where(
      and(
        eq(actionItem.actionId, row.id),
        inArray(actionItem.status, ["FAILED", "SKIPPED"]),
        notInArray(
          sql<string>`split_part(${actionItem.key}, ':', 1)`,
          Object.keys(kept),
        ),
      ),
    );
  return { id: row.id, kept, actor: row.actorDiscordUserId };
}
