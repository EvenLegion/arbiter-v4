import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { action, eventMessage } from "../../db/schema/index.ts";
import type { MessageRef } from "./store.ts";

type Target = Omit<MessageRef, "messageId"> & { readonly eventId: number };

const at = (target: Target, messageId: string) =>
  and(
    eq(eventMessage.eventSessionId, target.eventId),
    eq(eventMessage.kind, target.kind),
    eq(eventMessage.messageId, messageId),
  );

const columns = {
  kind: eventMessage.kind,
  channelId: eventMessage.channelId,
  messageId: eventMessage.messageId,
};

export async function claimMessage(
  db: Db,
  target: Target,
  claim: string,
): Promise<MessageRef> {
  const { eventId, kind, channelId } = target;
  const [claimed] = await db
    .insert(eventMessage)
    .values({ eventSessionId: eventId, kind, channelId, messageId: claim })
    .onConflictDoNothing({
      target: [eventMessage.eventSessionId, eventMessage.kind],
    })
    .returning(columns);
  if (claimed !== undefined) return claimed;
  const [current] = await db
    .select(columns)
    .from(eventMessage)
    .where(
      and(
        eq(eventMessage.eventSessionId, eventId),
        eq(eventMessage.kind, kind),
      ),
    );
  if (current === undefined) throw new Error("The message claim vanished");
  return current;
}

export async function takeOverMessage(
  db: Db,
  target: Target,
  from: string,
  claim: string,
): Promise<boolean> {
  const taken = await db
    .update(eventMessage)
    .set({ channelId: target.channelId, messageId: claim })
    .where(at(target, from))
    .returning({ id: eventMessage.id });
  return taken.length === 1;
}

export async function saveMessageId(
  db: Db,
  target: Target,
  claim: string,
  messageId: string,
): Promise<void> {
  await db.update(eventMessage).set({ messageId }).where(at(target, claim));
}

export async function actionStatus(db: Db, id: number) {
  const [row] = await db
    .select({ status: action.status })
    .from(action)
    .where(eq(action.id, id));
  return row?.status;
}
