import type { Clock } from "../clock.ts";
import type { Db } from "../db/client.ts";
import { discordReason } from "../discord/replies.ts";
import type { Log } from "../log.ts";
import { BACKOFF_MS, classify, MAX_ATTEMPTS } from "./errors.ts";
import { Cancelled, Reschedule, Stopping } from "./interrupts.ts";
import {
  insertItems,
  markItemsStarted,
  readItems,
  writeItems,
  type ItemState,
} from "./item-store.ts";
import {
  firstFailures,
  IDENTICAL_FAILURES,
  progressOf,
  summarize,
  type Item,
  type ItemSummary,
  type Progress,
} from "./item-summary.ts";
import { failureMessage, MAY_NOT_HAVE_BEEN_DELIVERED } from "./report.ts";
import type { StepRecord, Steps } from "./steps.ts";
import type { Owner, Tx } from "./store.ts";

export const FLUSH_RESULTS = 50;
export const FLUSH_MS = 15_000;
export const MARK_BATCH = 25;

export const CANCELLED_NOTE = "Not tried: the action was cancelled.";

export type FanOutEnd =
  | { readonly end: "done" | "cancelled"; readonly summary: ItemSummary }
  | {
      readonly end: "stopped";
      readonly summary: ItemSummary;
      readonly reason: string;
    }
  | { readonly end: "stopping" }
  | { readonly end: "later"; readonly delayMs: number };

export interface ItemOptions {
  readonly label?: string;
  readonly mode?: "retry" | "once";
  readonly required?: boolean;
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
  fail(required: boolean, label: string): void;
  partial(): void;
  stopping(): boolean;
  cancelled(): boolean;
  progress(progress: Progress): Promise<void>;
  lost(): Error;
}

interface FanOutRun {
  readonly db: Db;
  readonly clock: Clock;
  readonly log: Log;
  readonly ref: string;
  readonly owner: Owner;
  readonly mode: "retry" | "once";
  interrupted(): "stopping" | "cancelled" | undefined;
  save(tx: Tx, progress: Progress): Promise<void>;
  settle(end: FanOutEnd): void;
  progress(progress: Progress): Promise<void>;
  lost(): Error;
}

const delayFor = (attempts: number) =>
  BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1] ?? 0;

export async function fanOut<T extends Item>(
  run: FanOutRun,
  items: readonly T[],
  work: (item: T) => Promise<void>,
): Promise<FanOutEnd> {
  const { db, clock, log, owner, mode } = run;
  const keys = items.map((item) => item.key);
  if (new Set(keys).size !== keys.length) {
    throw new Error(`${run.ref}: item keys must be unique`);
  }
  const states = new Map<string, ItemState>();
  const buffer = new Map<string, ItemState>();
  const set = (state: ItemState) => {
    states.set(state.key, state);
    buffer.set(state.key, state);
  };
  for (const key of keys) {
    states.set(key, { key, status: "PENDING", note: null, attempts: 0 });
  }
  const inserted = await insertItems(db, owner.id, keys, clock.now());
  const known = inserted === keys.length ? [] : await readItems(db, owner.id);
  for (const row of known) {
    if (!states.has(row.key)) continue;
    if (row.status === "STARTED") {
      set({ ...row, status: "WARNED", note: MAY_NOT_HAVE_BEEN_DELIVERED });
    } else states.set(row.key, row);
  }

  let lastFlush = clock.now().getTime();
  const flush = async () => {
    const writes = [...buffer.values()];
    buffer.clear();
    const now = clock.now();
    const progress = progressOf(summarize(items, states));
    await db.transaction(async (tx) => {
      await run.save(tx, progress);
      await writeItems(tx, owner.id, writes, now);
    });
    lastFlush = now.getTime();
    await run.progress(progress);
  };
  const release = (rest: readonly T[]) => {
    if (mode !== "once") return;
    for (const { key } of rest) {
      const state = states.get(key);
      if (state?.status === "STARTED") set({ ...state, status: "PENDING" });
    }
  };

  const attempt = async (item: T): Promise<unknown> => {
    const prior = states.get(item.key) ?? {
      key: item.key,
      status: "PENDING" as const,
      note: null,
      attempts: 0,
    };
    try {
      await work(item);
      set({ ...prior, status: "DONE", note: null });
      return undefined;
    } catch (error) {
      const classified = classify(error);
      if (classified.kind === "rate_limited") {
        set({ ...prior, status: "PENDING" });
        return error;
      }
      if (classified.kind === "permanent" || classified.kind === "user") {
        const note =
          classified.kind === "user"
            ? classified.message
            : discordReason(classified.discord);
        set({ ...prior, status: "FAILED", note });
        return undefined;
      }
      const context = { err: error, ref: run.ref, item: item.key };
      if (classified.kind === "bug") log.error(context, "Item failed: bug");
      else log.warn(context, "Item failed; it may be retried");
      if (mode === "once") {
        set({ ...prior, status: "WARNED", note: MAY_NOT_HAVE_BEEN_DELIVERED });
        return undefined;
      }
      const attempts = prior.attempts + 1;
      const last = attempts >= MAX_ATTEMPTS;
      const note = last
        ? failureMessage(classified, run.ref)
        : error instanceof Error
          ? error.message
          : String(error);
      set({ ...prior, status: last ? "FAILED" : "PENDING", note, attempts });
      return undefined;
    }
  };

  const queue = items.filter(
    (item) => states.get(item.key)?.status === "PENDING",
  );
  const streak = firstFailures(
    [...states.values()].some((state) => state.status === "DONE"),
  );
  let interrupted: "stopping" | "cancelled" | undefined;
  let stopped: string | undefined;
  passes: for (let start = 0; start < queue.length; start += MARK_BATCH) {
    const batch = queue.slice(start, start + MARK_BATCH);
    interrupted = run.interrupted();
    if (interrupted !== undefined) break;
    if (mode === "once") {
      const marked = await markItemsStarted(
        db,
        owner,
        batch.map((item) => item.key),
        clock.now(),
      );
      if (marked !== batch.length) throw run.lost();
      for (const item of batch) {
        const state = states.get(item.key);
        if (state !== undefined)
          states.set(item.key, { ...state, status: "STARTED" });
      }
    }
    for (const [index, item] of batch.entries()) {
      interrupted = run.interrupted();
      if (interrupted !== undefined) {
        release(batch.slice(index));
        break passes;
      }
      const refused = await attempt(item);
      if (refused !== undefined) {
        release(batch.slice(index + 1));
        await flush();
        throw refused;
      }
      const state = states.get(item.key);
      stopped = streak(state?.status ?? "PENDING", state?.note ?? null);
      if (stopped !== undefined) {
        release(batch.slice(index + 1));
        break passes;
      }
      const more = start + index + 1 < queue.length;
      const due =
        buffer.size >= FLUSH_RESULTS ||
        clock.now().getTime() - lastFlush >= FLUSH_MS;
      if (more && due) await flush();
    }
  }

  if (interrupted === "stopping") {
    await flush();
    return { end: "stopping" };
  }
  const left = [...states.values()].filter(
    (state) => state.status === "PENDING",
  );
  if (interrupted === undefined && stopped === undefined && left.length > 0) {
    await flush();
    return {
      end: "later",
      delayMs: delayFor(Math.max(...left.map((state) => state.attempts))),
    };
  }
  const note =
    stopped === undefined
      ? CANCELLED_NOTE
      : `Not tried: the first ${IDENTICAL_FAILURES} failed the same way.`;
  for (const state of left) set({ ...state, status: "SKIPPED", note });
  const summary = summarize(items, states);
  const end: FanOutEnd =
    stopped !== undefined
      ? { end: "stopped", summary, reason: stopped }
      : interrupted === "cancelled"
        ? { end: "cancelled", summary }
        : { end: "done", summary };
  run.settle(end);
  await flush();
  return end;
}

const settled = (label: string, end: FanOutEnd): StepRecord | undefined => {
  if (end.end === "done" || end.end === "cancelled") {
    return { status: "done", label, items: end.summary };
  }
  if (end.end !== "stopped") return undefined;
  const reason = `The first ${IDENTICAL_FAILURES} failed the same way: ${end.reason}`;
  return { status: "failed", label, reason, items: end.summary };
};

export function createForEachItem(run: ItemRun): ForEachItem {
  const { ref, steps } = run;
  return async (name, items, work, options = {}) => {
    const { label = name, mode = "retry", required = true } = options;
    const prior = steps[name];
    if (prior?.status === "done" && prior.items) {
      if (prior.items.failed + prior.items.warned > 0) run.partial();
      return prior.items;
    }
    if (prior?.status === "failed" && prior.items) {
      run.fail(required, label);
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
      const record = settled(label, end);
      if (record !== undefined) steps[name] = record;
    };
    const end = await fanOut(
      {
        ...run,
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
    if (end.end === "stopped") run.fail(required, label);
    if (end.summary.failed + end.summary.warned > 0) run.partial();
    return end.summary;
  };
}
