import { DiscordError } from "../discord/port.ts";
import type { ItemOptions } from "./for-each-item.ts";
import type { Item, ItemSummary } from "./item-summary.ts";
import type { ActionContext } from "./steps.ts";

export const SETTLE_ROUNDS = 3;

export async function settle<K>(
  pending: readonly K[],
  round: (pending: readonly K[], n: number) => Promise<readonly K[]>,
  gaveUp: (left: readonly K[]) => string,
): Promise<void> {
  let left = pending;
  for (let n = 0; n < SETTLE_ROUNDS; n += 1) {
    if (left.length === 0) return;
    left = await round(left, n);
  }
  if (left.length === 0) return;
  throw new DiscordError("unavailable", gaveUp(left));
}

export const CONFIRM_BATCH = 20;

export interface ConfirmBatch {
  readonly key: string;
  readonly label: string;
  readonly userIds: readonly string[];
}

export function confirmBatches(userIds: readonly string[]): ConfirmBatch[] {
  const count = Math.ceil(userIds.length / CONFIRM_BATCH);
  return Array.from({ length: count }, (_, n) => {
    const start = n * CONFIRM_BATCH;
    const batch = userIds.slice(start, start + CONFIRM_BATCH);
    const label = `Members ${start + 1} to ${start + batch.length} of ${userIds.length}`;
    return { key: String(n + 1), label, userIds: batch };
  });
}

export function confirmedRecipients(
  batches: readonly Pick<ConfirmBatch, "key" | "userIds">[],
  confirmed: {
    readonly skipped: number;
    readonly problems: readonly { readonly key: string }[];
  },
): string[] {
  if (confirmed.skipped > 0) return [];
  const unconfirmed = new Set(confirmed.problems.map((problem) => problem.key));
  return batches.flatMap((batch) =>
    unconfirmed.has(batch.key) ? [] : batch.userIds,
  );
}

type Confirm<I> = {
  readonly name: string;
  readonly label: string;
  readonly remedy: string;
} & (
  | {
      readonly stored: "fan-out";
      readonly batch: (userIds: readonly string[]) => Promise<void>;
    }
  | {
      readonly stored: "step";
      readonly all: (items: readonly I[]) => Promise<void>;
    }
);

export interface Applied<I> {
  readonly applied: ItemSummary | undefined;
  readonly changed: readonly I[];
  readonly confirmed: readonly string[] | undefined;
}

export async function applyAndConfirm<I extends Item>(
  ctx: ActionContext,
  items: readonly I[],
  spec: {
    readonly apply: ItemOptions & {
      readonly name: string;
      readonly one: (item: I) => Promise<void>;
    };
    readonly confirm: Confirm<I>;
    readonly skipConfirm?: (item: I) => boolean;
  },
): Promise<Applied<I>> {
  if (items.length === 0) {
    return { applied: undefined, changed: [], confirmed: undefined };
  }
  const { name, one, ...options } = spec.apply;
  const applied = await ctx.forEachItem(name, items, one, options);
  const failed = new Set(applied.problems.map((problem) => problem.key));
  const changed = items.filter(
    (item) => !failed.has(item.key) && spec.skipConfirm?.(item) !== true,
  );
  if (changed.length === 0) return { applied, changed, confirmed: undefined };
  const { confirm } = spec;
  const how = { required: false, remedy: confirm.remedy } as const;
  if (confirm.stored === "step") {
    await ctx.step(confirm.name, () => confirm.all(changed), {
      label: confirm.label,
      ...how,
    });
    return { applied, changed, confirmed: undefined };
  }
  const batches = confirmBatches(changed.map((item) => item.key));
  const summary = await ctx.forEachItem(
    confirm.name,
    batches,
    (batch) => confirm.batch(batch.userIds),
    { label: `${confirm.label} (batches of ${CONFIRM_BATCH})`, ...how },
  );
  return {
    applied,
    changed,
    confirmed: confirmedRecipients(batches, summary),
  };
}
