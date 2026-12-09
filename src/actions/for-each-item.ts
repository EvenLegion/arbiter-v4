import type { Clock } from "../clock.ts";
import type { Db } from "../db/client.ts";
import type { Log } from "../log.ts";
import { Cancelled, Reschedule, Stopping } from "./interrupts.ts";
import type { Item, ItemSummary, Progress } from "./item-summary.ts";
import { fanOut, type FanOutEnd } from "./items.ts";
import { recordCause, type Cause } from "./outcome.ts";
import type { StepRecord, Steps } from "./steps.ts";
import type { Owner, Tx } from "./store.ts";

export interface ItemOptions {
  readonly label?: string;
  readonly mode?: "retry" | "once";
  readonly required?: boolean;
  readonly remedy?: string;
}

export type ForEachItem = <T extends Item>(
  name: string,
  items: readonly T[],
  work: (item: T) => Promise<void>,
  options?: ItemOptions,
) => Promise<ItemSummary>;

export interface ItemRun {
  readonly db: Db;
  readonly clock: Clock;
  readonly log: Log;
  readonly ref: string;
  readonly owner: Owner;
  readonly steps: Steps;
  dirty(): boolean;
  persist(tx?: Tx, progress?: Progress): Promise<void>;
  fail(required: boolean, label: string, cause: Cause): void;
  partial(): void;
  began(): void;
  stopping(): boolean;
  cancelled(): boolean;
  lastChance(): boolean;
  progress(progress: Progress): Promise<void>;
  lost(): Error;
  uncertain(): void;
}

const settled = (
  label: string,
  end: FanOutEnd,
  remedy: string | undefined,
): StepRecord | undefined => {
  const fix = remedy === undefined ? {} : { remedy };
  if (end.end === "done" || end.end === "cancelled") {
    const { summary: items } = end;
    const troubled = items.failed + items.warned > 0;
    return { status: "done", label, items, ...(troubled ? fix : {}) };
  }
  if (end.end !== "stopped") return undefined;
  const { reason, summary: items } = end;
  return end.kind === undefined
    ? { status: "failed", label, reason, items, ...fix }
    : { status: "failed", label, reason, kind: end.kind, items, ...fix };
};

export function createForEachItem(run: ItemRun): ForEachItem {
  const { ref, steps } = run;
  return async (name, items, work, options = {}) => {
    if (name.includes(":") || /^\d+$/.test(name)) {
      throw new Error(
        `${ref}: fan-out name ${name} may not contain ":" or be a number`,
      );
    }
    run.began();
    const { label = name, mode = "retry", required = true } = options;
    const prior = steps[name];
    if (
      (prior?.status === "done" || prior?.status === "failed") &&
      prior.items &&
      prior.remedy === undefined &&
      options.remedy !== undefined &&
      (prior.status === "failed" || prior.items.failed + prior.items.warned > 0)
    ) {
      steps[name] = { ...prior, remedy: options.remedy };
    }
    if (prior?.status === "done" && prior.items) {
      if (prior.items.failed + prior.items.warned > 0) run.partial();
      return prior.items;
    }
    if (prior?.status === "failed" && prior.items) {
      run.fail(required, label, recordCause(prior) ?? "discord");
      return prior.items;
    }
    if (prior !== undefined) throw new Error(`${ref}: ${name} is a step`);
    if (run.stopping()) throw new Stopping(`${ref} stops for shutdown`);
    if (run.dirty()) await run.persist();
    const interrupted = () => {
      if (run.stopping()) return "stopping";
      return run.cancelled() ? "cancelled" : undefined;
    };
    const settle = (end: FanOutEnd) => {
      const record = settled(label, end, options.remedy);
      if (record !== undefined) steps[name] = record;
      return () => {
        delete steps[name];
      };
    };
    const end = await fanOut(
      {
        ...run,
        name,
        mode,
        interrupted,
        settle,
        save: (tx, progress) => run.persist(tx, progress),
      },
      items,
      work,
    );
    if (end.end === "stopping") throw new Stopping(`${ref} stops for shutdown`);
    if (end.end === "later") throw new Reschedule(end.delayMs);
    if (end.end === "cancelled") throw new Cancelled(`${ref} was cancelled`);
    if (end.end === "stopped") {
      const record = steps[name];
      run.fail(required, label, (record && recordCause(record)) ?? "discord");
    }
    if (end.summary.failed + end.summary.warned > 0) run.partial();
    return end.summary;
  };
}
