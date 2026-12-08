import { and, asc, eq, inArray, like, ne, or, sql } from "drizzle-orm";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  action,
  event,
  eventChannel,
  eventMessage,
  eventTier,
} from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import { ensureUsers } from "../members/store.ts";
import {
  assertEventTransition,
  holdsChannel,
  pendingActionId,
  PENDING_THREAD,
  pendingMessageId,
  pendingThreadId,
  settingUp,
  RESERVING_STATES,
  TRACKED_KINDS,
  type ChannelKind,
  type EventState,
  type MessageKind,
} from "./policy.ts";

type Queryable = Db | Tx;

export interface Holder {
  readonly id: number;
  readonly name: string;
  readonly state: EventState;
  readonly threadId: string;
  readonly summaryMessageId: string | null;
}

export async function lockChannel(tx: Tx, channelId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${channelId}::bigint)`);
}

export async function reserveChannel(
  tx: Tx,
  channelId: string,
): Promise<Holder | null> {
  await lockChannel(tx, channelId);
  const holders = await tx
    .select({
      id: event.id,
      name: event.name,
      state: event.state,
      threadId: event.threadId,
      summaryMessageId: eventMessage.messageId,
    })
    .from(eventChannel)
    .innerJoin(event, eq(event.id, eventChannel.eventSessionId))
    .leftJoin(
      eventMessage,
      and(
        eq(eventMessage.eventSessionId, event.id),
        eq(eventMessage.kind, "TRACKING_SUMMARY"),
      ),
    )
    .where(
      and(
        eq(eventChannel.channelId, channelId),
        inArray(eventChannel.kind, [...TRACKED_KINDS]),
        inArray(event.state, [...RESERVING_STATES]),
      ),
    );
  if (holders.length === 0) return null;
  const setups = holders.flatMap((h) => settingUp(h) ?? []);
  const statuses = new Map(
    setups.length === 0
      ? []
      : (
          await tx
            .select({ id: action.id, status: action.status })
            .from(action)
            .where(inArray(action.id, setups))
        ).map((row) => [row.id, row.status]),
  );
  const holder = holders.find((h) =>
    holdsChannel(h, statuses.get(settingUp(h) ?? 0)),
  );
  if (holder !== undefined) return holder;
  await tx
    .update(event)
    .set({ state: "CANCELLED" })
    .where(
      and(
        inArray(
          event.id,
          holders.map((h) => h.id),
        ),
        eq(event.state, "DRAFT"),
      ),
    );
  return null;
}

export type Host = Pick<
  Member,
  "userId" | "username" | "globalName" | "nickname" | "avatarUrl"
>;

export interface NewDraft {
  readonly actionId: number;
  readonly channelId: string;
  readonly tierCode: string;
  readonly name: string;
  readonly expectedDuration: number;
  readonly host: Host;
}

export type DraftResult =
  | {
      readonly kind: "created";
      readonly eventId: number;
      readonly hostUserId: string;
      readonly tierName: string;
    }
  | { readonly kind: "reserved"; readonly holder: Holder }
  | { readonly kind: "unknownTier" };

export async function createDraft(
  tx: Tx,
  draft: NewDraft,
): Promise<DraftResult> {
  const [tier] = await tx
    .select({ id: eventTier.id, name: eventTier.name })
    .from(eventTier)
    .where(eq(eventTier.code, draft.tierCode));
  if (tier === undefined) return { kind: "unknownTier" };
  const holder = await reserveChannel(tx, draft.channelId);
  if (holder !== null) return { kind: "reserved", holder };
  const [host] = await ensureUsers(tx, [draft.host]);
  if (host === undefined) throw new Error("The host's user was not saved");
  const [created] = await tx
    .insert(event)
    .values({
      hostUserId: host.id,
      eventTierId: tier.id,
      threadId: pendingThreadId(draft.actionId),
      name: draft.name,
      state: "DRAFT",
      expectedEventDuration: draft.expectedDuration,
    })
    .returning({ id: event.id });
  if (created === undefined) throw new Error("The draft event was not saved");
  await tx.insert(eventChannel).values({
    eventSessionId: created.id,
    channelId: draft.channelId,
    kind: "PARENT_VC",
    addedByUserId: host.id,
  });
  return {
    kind: "created",
    eventId: created.id,
    hostUserId: host.id,
    tierName: tier.name,
  };
}

export async function threadClaims(
  db: Queryable,
  threadIds: readonly string[],
  eventId: number,
): Promise<{ threadId: string; name: string; tierName: string }[]> {
  return db
    .select({
      threadId: event.threadId,
      name: event.name,
      tierName: eventTier.name,
    })
    .from(event)
    .innerJoin(eventTier, eq(eventTier.id, event.eventTierId))
    .where(
      or(
        inArray(event.threadId, [...threadIds]),
        and(
          eq(event.state, "DRAFT"),
          like(event.threadId, `${PENDING_THREAD}%`),
          ne(event.id, eventId),
        ),
      ),
    );
}

export async function storeThread(
  tx: Tx,
  thread: {
    readonly eventId: number;
    readonly threadId: string;
    readonly addedByUserId: string;
    readonly actionId: number;
  },
): Promise<void> {
  await tx
    .update(event)
    .set({ threadId: thread.threadId })
    .where(eq(event.id, thread.eventId));
  await tx
    .insert(eventChannel)
    .values({
      eventSessionId: thread.eventId,
      channelId: thread.threadId,
      kind: "EVENT_THREAD",
      addedByUserId: thread.addedByUserId,
    })
    .onConflictDoNothing({
      target: [eventChannel.eventSessionId, eventChannel.channelId],
    });
  await tx
    .insert(eventMessage)
    .values({
      eventSessionId: thread.eventId,
      kind: "TRACKING_SUMMARY",
      channelId: thread.threadId,
      messageId: pendingMessageId(thread.actionId),
    })
    .onConflictDoNothing({
      target: [eventMessage.eventSessionId, eventMessage.kind],
    });
}

export async function transitionEvent(
  db: Queryable,
  change: {
    readonly eventId: number;
    readonly from: EventState;
    readonly to: EventState;
    readonly set?: Partial<typeof event.$inferInsert>;
  },
): Promise<{ readonly id: number; readonly name: string } | undefined> {
  assertEventTransition(change.from, change.to);
  const [row] = await db
    .update(event)
    .set({ ...change.set, state: change.to })
    .where(and(eq(event.id, change.eventId), eq(event.state, change.from)))
    .returning({ id: event.id, name: event.name });
  return row;
}

export async function eventState(
  db: Queryable,
  eventId: number,
): Promise<EventState | undefined> {
  const [row] = await db
    .select({ state: event.state })
    .from(event)
    .where(eq(event.id, eventId));
  return row?.state;
}

export interface EventView {
  readonly id: number;
  readonly name: string;
  readonly state: EventState;
  readonly threadId: string | null;
  readonly eventPingSentAt: Date | null;
  readonly tierName: string;
  readonly meritAmount: number;
  readonly hostDiscordUserId: string;
  readonly channels: readonly {
    readonly channelId: string;
    readonly kind: ChannelKind;
  }[];
  readonly messages: readonly MessageRef[];
}

export interface MessageRef {
  readonly kind: MessageKind;
  readonly channelId: string;
  readonly messageId: string;
}

export async function loadEvent(
  db: Queryable,
  eventId: number,
): Promise<EventView | undefined> {
  const row = await db.query.event.findFirst({
    where: eq(event.id, eventId),
    columns: {
      id: true,
      name: true,
      state: true,
      threadId: true,
      eventPingSentAt: true,
    },
    with: {
      tier: {
        columns: { name: true },
        with: { meritType: { columns: { meritAmount: true } } },
      },
      host: { columns: { discordUserId: true } },
      channels: {
        columns: { channelId: true, kind: true },
        orderBy: [asc(eventChannel.id)],
      },
      messages: { columns: { kind: true, channelId: true, messageId: true } },
    },
  });
  if (row === undefined) return undefined;
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    threadId: pendingActionId(row.threadId) === null ? row.threadId : null,
    eventPingSentAt: row.eventPingSentAt,
    tierName: row.tier.name,
    meritAmount: row.tier.meritType.meritAmount,
    hostDiscordUserId: row.host.discordUserId,
    channels: row.channels,
    messages: row.messages,
  };
}
