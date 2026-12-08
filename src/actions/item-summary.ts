import { z } from "zod";
import type { ItemState, ItemStatus } from "./item-store.ts";
import { itemProblem, type ItemProblem } from "./report.ts";

export const IDENTICAL_FAILURES = 5;

export interface Item {
  readonly key: string;
  readonly label: string;
}

export const itemSummary = z.object({
  total: z.number(),
  done: z.number(),
  warned: z.number(),
  failed: z.number(),
  skipped: z.number(),
  problems: z.array(itemProblem),
});

export const progressSchema = itemSummary.omit({ problems: true });

export type ItemSummary = z.infer<typeof itemSummary>;
export type Progress = z.infer<typeof progressSchema>;

export function summarize(
  items: readonly Item[],
  states: ReadonlyMap<string, ItemState>,
): ItemSummary {
  const summary = { total: items.length, done: 0, warned: 0, failed: 0 };
  let skipped = 0;
  const problems: ItemProblem[] = [];
  for (const { key, label } of items) {
    const state = states.get(key);
    if (state?.status === "DONE") summary.done += 1;
    if (state?.status === "SKIPPED") skipped += 1;
    if (state?.status === "FAILED" || state?.status === "WARNED") {
      summary[state.status === "FAILED" ? "failed" : "warned"] += 1;
      problems.push({
        key,
        label,
        status: state.status,
        note: state.note ?? "",
      });
    }
  }
  return { ...summary, skipped, problems };
}

export const progressOf = (summary: ItemSummary): Progress => {
  const { total, done, warned, failed, skipped } = summary;
  return { total, done, warned, failed, skipped };
};

export function firstFailures(
  alreadyDone: boolean,
): (status: ItemStatus, note: string | null) => string | undefined {
  const notes: (string | null)[] = [];
  let broken = alreadyDone;
  return (status, note) => {
    if (broken || status === "WARNED") return undefined;
    if (status !== "FAILED" || (notes.length > 0 && notes[0] !== note)) {
      broken = true;
      return undefined;
    }
    notes.push(note);
    if (notes.length < IDENTICAL_FAILURES) return undefined;
    broken = true;
    return note ?? "";
  };
}
