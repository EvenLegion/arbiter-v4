import type { Db } from "../db/client.ts";
import { readItems, type ItemState } from "./item-store.ts";
import { summarize } from "./item-summary.ts";
import { MAY_NOT_HAVE_BEEN_DELIVERED } from "./report.ts";
import type { Steps } from "./steps.ts";

export const UNFINISHED = "the action ended before this finished.";

export const NOT_REACHED = "Not tried: the action ended before it got here.";

export interface Unfinished {
  readonly steps: Steps;
  readonly settle: readonly ItemState[];
}

const settled = (state: ItemState): ItemState => {
  if (state.status === "PENDING") {
    return { ...state, status: "SKIPPED", note: NOT_REACHED };
  }
  if (state.status === "STARTED") {
    return { ...state, status: "WARNED", note: MAY_NOT_HAVE_BEEN_DELIVERED };
  }
  return state;
};

export async function unfinishedFanOuts(
  db: Db,
  actionId: number,
  recorded: Steps,
): Promise<Unfinished> {
  const groups = new Map<string, ItemState[]>();
  for (const row of await readItems(db, actionId)) {
    const at = row.key.indexOf(":");
    const name = row.key.slice(0, at);
    if (at < 0 || recorded[name] !== undefined) continue;
    const group = groups.get(name) ?? [];
    group.push({ ...row, key: row.key.slice(at + 1) });
    groups.set(name, group);
  }
  const steps: Steps = {};
  const settle: ItemState[] = [];
  for (const [name, group] of groups) {
    const states = new Map<string, ItemState>();
    for (const row of group) {
      const state = settled(row);
      states.set(row.key, state);
      if (state !== row) settle.push({ ...state, key: `${name}:${row.key}` });
    }
    const items = group.map(({ key }) => ({ key, label: key }));
    steps[name] = {
      status: "failed",
      label: name,
      reason: UNFINISHED,
      items: summarize(items, states),
    };
  }
  return { steps, settle };
}
