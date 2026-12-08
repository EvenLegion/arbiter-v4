import { and, eq, exists, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { action, actionItem } from "../db/schema/index.ts";
import { owned, type Owner, type Tx } from "./store.ts";

export type ItemStatus = (typeof actionItem.$inferSelect)["status"];

export interface ItemState {
  readonly key: string;
  readonly status: ItemStatus;
  readonly note: string | null;
  readonly attempts: number;
}

export async function insertItems(
  db: Db,
  actionId: number,
  keys: readonly string[],
  now: Date,
): Promise<number> {
  if (keys.length === 0) return 0;
  const inserted = await db
    .insert(actionItem)
    .values(keys.map((key) => ({ actionId, key, updatedAt: now })))
    .onConflictDoNothing()
    .returning({ key: actionItem.key });
  return inserted.length;
}

export async function hasItems(db: Db, actionId: number): Promise<boolean> {
  const [row] = await db
    .select({ actionId: actionItem.actionId })
    .from(actionItem)
    .where(eq(actionItem.actionId, actionId))
    .limit(1);
  return row !== undefined;
}

export async function readItems(
  db: Db,
  actionId: number,
): Promise<ItemState[]> {
  return db
    .select({
      key: actionItem.key,
      status: actionItem.status,
      note: actionItem.note,
      attempts: actionItem.attempts,
    })
    .from(actionItem)
    .where(eq(actionItem.actionId, actionId));
}

export async function markItemsStarted(
  db: Db,
  owner: Owner,
  keys: readonly string[],
  now: Date,
): Promise<number> {
  const marked = await db
    .update(actionItem)
    .set({ status: "STARTED", updatedAt: now })
    .where(
      and(
        eq(actionItem.actionId, owner.id),
        inArray(actionItem.key, [...keys]),
        eq(actionItem.status, "PENDING"),
        exists(db.select({ id: action.id }).from(action).where(owned(owner))),
      ),
    )
    .returning({ key: actionItem.key });
  return marked.length;
}

const excluded = (column: string) =>
  sql.raw(`excluded.${JSON.stringify(column)}`);

export async function writeItems(
  tx: Tx,
  actionId: number,
  items: readonly ItemState[],
  now: Date,
): Promise<void> {
  if (items.length === 0) return;
  await tx
    .insert(actionItem)
    .values(items.map((item) => ({ ...item, actionId, updatedAt: now })))
    .onConflictDoUpdate({
      target: [actionItem.actionId, actionItem.key],
      set: {
        status: excluded("status"),
        note: excluded("note"),
        attempts: excluded("attempts"),
        updatedAt: excluded("updatedAt"),
      },
    });
}
