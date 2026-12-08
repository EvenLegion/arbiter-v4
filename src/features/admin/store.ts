import { count, desc, eq } from "drizzle-orm";
import type { ActionStatus } from "../../actions/machine.ts";
import type { ActionRow } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import { action, actionItem } from "../../db/schema/index.ts";

export const LISTED = 15;

export type Listed = Pick<
  ActionRow,
  "id" | "kind" | "status" | "progress" | "actorDiscordUserId" | "createdAt"
>;

export async function recentActions(
  db: Db,
  status: ActionStatus | undefined,
): Promise<Listed[]> {
  return db
    .select({
      id: action.id,
      kind: action.kind,
      status: action.status,
      progress: action.progress,
      actorDiscordUserId: action.actorDiscordUserId,
      createdAt: action.createdAt,
    })
    .from(action)
    .where(status === undefined ? undefined : eq(action.status, status))
    .orderBy(desc(action.createdAt), desc(action.id))
    .limit(LISTED);
}

export type ItemCounts = Partial<
  Record<(typeof actionItem.$inferSelect)["status"], number>
>;

export async function actionDetail(
  db: Db,
  id: number,
): Promise<{ row: ActionRow; items: ItemCounts } | undefined> {
  const [row] = await db.select().from(action).where(eq(action.id, id));
  if (row === undefined) return undefined;
  const counts = await db
    .select({ status: actionItem.status, count: count() })
    .from(actionItem)
    .where(eq(actionItem.actionId, id))
    .groupBy(actionItem.status);
  const items = Object.fromEntries(counts.map((c) => [c.status, c.count]));
  return { row, items };
}
