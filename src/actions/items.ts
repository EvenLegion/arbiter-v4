import type { Clock } from "../clock.ts";
import type { Db } from "../db/client.ts";
import { discordKindOf, discordReason } from "../discord/replies.ts";
import type { Log } from "../log.ts";
import {
  BACKOFF_MS,
  classify,
  errorText,
  ItemWarning,
  MAX_ATTEMPTS,
  type Classified,
} from "./errors.ts";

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
import type { Owner, Tx } from "./store.ts";
import { mayHaveCommitted } from "./errors.ts";

export const FLUSH_RESULTS = 50;
export const FLUSH_MS = 15_000;
export const MARK_BATCH = 25;
export const TRANSIENT_FAILURES = 5;

export const CANCELLED_NOTE = "Not tried: the action was cancelled.";

export type FanOutEnd =
  | { readonly end: "done" | "cancelled"; readonly summary: ItemSummary }
  | {
      readonly end: "stopped";
      readonly summary: ItemSummary;
      readonly reason: string;
      readonly kind?: string;
    }
  | { readonly end: "stopping" }
  | { readonly end: "later"; readonly delayMs: number };

export interface FanOutRun {
  readonly name: string;
  readonly db: Db;
  readonly clock: Clock;
  readonly log: Log;
  readonly ref: string;
  readonly owner: Owner;
  readonly mode: "retry" | "once";
  interrupted(): "stopping" | "cancelled" | undefined;
  save(tx: Tx, progress: Progress): Promise<void>;
  settle(end: FanOutEnd): () => void;
  uncertain(): void;
  lastChance(): boolean;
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
  const prefix = `${run.name}:`;
  const stored = (key: string) => `${prefix}${key}`;
  const inserted = await insertItems(
    db,
    owner.id,
    keys.map(stored),
    clock.now(),
  );
  const known =
    inserted === keys.length
      ? []
      : (await readItems(db, owner.id)).flatMap((row) =>
          row.key.startsWith(prefix)
            ? [{ ...row, key: row.key.slice(prefix.length) }]
            : [],
        );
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
      const rows = writes.map((write) => ({
        ...write,
        key: stored(write.key),
      }));
      await writeItems(tx, owner.id, rows, now);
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

  let transient = 0;
  const attempt = async (item: T): Promise<unknown> => {
    const prior = states.get(item.key) ?? {
      key: item.key,
      status: "PENDING" as const,
      note: null,
      attempts: 0,
    };
    try {
      await work(item);
      transient = 0;
      set({ ...prior, status: "DONE", note: null });
      return undefined;
    } catch (error) {
      if (error instanceof ItemWarning) {
        set({ ...prior, status: "WARNED", note: error.message });
        return undefined;
      }
      const classified = classify(error);
      if (classified.kind === "rate_limited") {
        set({ ...prior, status: "PENDING" });
        return error;
      }
      if (classified.kind === "permanent" || classified.kind === "user") {
        transient = 0;
        const note =
          classified.kind === "user"
            ? classified.message
            : discordReason(classified.discord);
        set({ ...prior, status: "FAILED", note });
        return undefined;
      }
      if (classified.kind === "transient") transient += 1;
      const context = { err: error, ref: run.ref, item: item.key };
      if (classified.kind === "bug") log.error(context, "Item failed: bug");
      else log.warn(context, "Item failed; it may be retried");
      if (mode === "once") {
        set({ ...prior, status: "WARNED", note: MAY_NOT_HAVE_BEEN_DELIVERED });
        return undefined;
      }
      const attempts = prior.attempts + 1;
      const last = attempts >= MAX_ATTEMPTS;
      const note = last ? failureMessage(classified) : errorText(error);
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
  let stopped: { reason: string; note: string; kind?: string } | undefined;
  let refusal: unknown;
  passes: for (let start = 0; start < queue.length; start += MARK_BATCH) {
    const batch = queue.slice(start, start + MARK_BATCH);
    interrupted = run.interrupted();
    if (interrupted !== undefined) break;
    if (mode === "once") {
      const marked = await markItemsStarted(
        db,
        owner,
        batch.map((item) => stored(item.key)),
        clock.now(),
      );
      if (marked !== batch.length) {
        const counts = { ref: run.ref, expected: batch.length, marked };
        log.error(counts, "Pre-mark matched fewer items than expected");
        throw run.lost();
      }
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
        if (!run.lastChance()) {
          await flush();
          throw refused;
        }
        refusal = refused;
        stopped = giveUp(classify(refused));
        break passes;
      }
      if (transient >= TRANSIENT_FAILURES) {
        release(batch.slice(index + 1));
        break passes;
      }
      const state = states.get(item.key);
      const same = streak(state?.status ?? "PENDING", state?.note ?? null);
      if (same !== undefined) {
        const kind = discordKindOf(same);
        stopped = {
          reason: `The first ${IDENTICAL_FAILURES} failed the same way: ${same}`,
          note: `Not tried: the first ${IDENTICAL_FAILURES} failed the same way.`,
          ...(kind === undefined ? {} : { kind }),
        };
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
  const note = stopped?.note ?? CANCELLED_NOTE;
  for (const state of left) set({ ...state, status: "SKIPPED", note });
  const summary = summarize(items, states);
  const end: FanOutEnd =
    stopped !== undefined
      ? {
          end: "stopped",
          summary,
          reason: stopped.reason,
          ...(stopped.kind === undefined ? {} : { kind: stopped.kind }),
        }
      : interrupted === "cancelled"
        ? { end: "cancelled", summary }
        : { end: "done", summary };
  const undo = run.settle(end);
  await flush().catch((error: unknown) => {
    undo();
    if (mayHaveCommitted(error)) run.uncertain();
    throw error;
  });
  if (refusal !== undefined) throw refusal;
  return end;
}

const giveUp = (classified: Classified) => ({
  kind: "rate_limited",
  reason: failureMessage(classified),
  note: "Not tried: Discord kept rate-limiting this action.",
});
