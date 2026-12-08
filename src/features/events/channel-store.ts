import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  event,
  eventChannel,
  eventMessage,
  eventTier,
  user,
} from "../../db/schema/index.ts";
import {
  CHOICE_LIMIT,
  RESERVING_STATES,
  reservesChannel,
  TRACKED_KINDS,
  type EventState,
} from "./policy.ts";
import { ensureUsers, type Profile } from "../members/store.ts";
import {
  liveEvents,
  reserveChannel,
  summaryMark,
  type Holder,
} from "./store.ts";

export interface NewChild {
  readonly eventId: number;
  readonly channelId: string;
  readonly actorDiscordUserId: string;
  readonly actor: Profile | null;
}

export type ChildResult =
  | { readonly kind: "added"; readonly name: string }
  | { readonly kind: "tracked"; readonly name: string }
  | { readonly kind: "parent"; readonly name: string }
  | { readonly kind: "reserved"; readonly holder: Holder }
  | { readonly kind: "closed"; readonly state: EventState | undefined }
  | { readonly kind: "unknownActor" };

export async function addChild(tx: Tx, child: NewChild): Promise<ChildResult> {
  const holder = await reserveChannel(tx, child.channelId);
  if (holder !== null && holder.id !== child.eventId) {
    return { kind: "reserved", holder };
  }
  const [target] = await tx
    .select({
      name: event.name,
      state: event.state,
      userId: sql<
        string | null
      >`coalesce(${user.mergedIntoUserId}, ${user.id})`,
    })
    .from(event)
    .leftJoin(user, eq(user.discordUserId, child.actorDiscordUserId))
    .where(eq(event.id, child.eventId))
    .for("share", { of: event });
  if (target === undefined || !reservesChannel(target.state)) {
    return { kind: "closed", state: target?.state };
  }
  const { name } = target;
  if (holder !== null) {
    return holder.kind === "PARENT_VC"
      ? { kind: "parent", name }
      : { kind: "tracked", name };
  }
  const [ensured] =
    target.userId === null && child.actor !== null
      ? await ensureUsers(tx, [child.actor])
      : [];
  const addedBy = target.userId ?? ensured?.id;
  if (addedBy === undefined) return { kind: "unknownActor" };
  await tx
    .insert(eventChannel)
    .values({
      eventSessionId: child.eventId,
      channelId: child.channelId,
      kind: "CHILD_VC",
      addedByUserId: addedBy,
    })
    .onConflictDoNothing({
      target: [eventChannel.eventSessionId, eventChannel.channelId],
    });
  return { kind: "added", name };
}

export async function stillHolds(
  db: Db,
  eventId: number,
  channelId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ state: event.state })
    .from(eventChannel)
    .innerJoin(event, eq(event.id, eventChannel.eventSessionId))
    .where(
      and(
        eq(eventChannel.eventSessionId, eventId),
        eq(eventChannel.channelId, channelId),
      ),
    );
  return row !== undefined && reservesChannel(row.state);
}

const containing = (text: string) =>
  `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`;

export interface EventChoice {
  readonly id: number;
  readonly name: string;
  readonly state: EventState;
  readonly tierName: string;
}

export async function liveEventChoices(
  db: Db,
  typed: string,
): Promise<EventChoice[]> {
  const rows = await db
    .select({
      id: event.id,
      name: event.name,
      state: event.state,
      threadId: event.threadId,
      summaryMessageId: eventMessage.messageId,
      tierName: eventTier.name,
    })
    .from(event)
    .innerJoin(eventTier, eq(eventTier.id, event.eventTierId))
    .leftJoin(eventMessage, summaryMark)
    .where(
      and(
        inArray(event.state, [...RESERVING_STATES]),
        or(
          ilike(event.name, containing(typed)),
          ilike(eventTier.name, containing(typed)),
        ),
      ),
    )
    .orderBy(desc(event.updatedAt), desc(event.id));
  return (await liveEvents(db, rows)).slice(0, CHOICE_LIMIT);
}

export async function reservedChannels(db: Db): Promise<Set<string>> {
  const rows = await db
    .select({
      channelId: eventChannel.channelId,
      state: event.state,
      threadId: event.threadId,
      summaryMessageId: eventMessage.messageId,
    })
    .from(eventChannel)
    .innerJoin(event, eq(event.id, eventChannel.eventSessionId))
    .leftJoin(eventMessage, summaryMark)
    .where(
      and(
        inArray(eventChannel.kind, [...TRACKED_KINDS]),
        inArray(event.state, [...RESERVING_STATES]),
      ),
    );
  const live = await liveEvents(db, rows);
  return new Set(live.map((row) => row.channelId));
}
