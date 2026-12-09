import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  like,
  notLike,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Tx } from "../../actions/store.ts";
import type { Db } from "../../db/client.ts";
import {
  action,
  event,
  eventChannel,
  eventMessage,
  eventTier,
  meritType,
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
  type Reservation,
} from "./policy.ts";

type Queryable = Db | Tx;

export interface Holder {
  readonly id: number;
  readonly name: string;
  readonly state: EventState;
  readonly threadId: string;
  readonly summaryMessageId: string | null;
  readonly kind: ChannelKind;
}

export async function lockChannel(tx: Tx, channelId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${channelId}::bigint)`);
}

export const summaryMark = and(
  eq(eventMessage.eventSessionId, event.id),
  eq(eventMessage.kind, "TRACKING_SUMMARY"),
);

export async function liveEvents<T extends Reservation>(
  db: Queryable,
  rows: readonly T[],
): Promise<T[]> {
  const setups = rows.flatMap((row) => settingUp(row) ?? []);
  if (setups.length === 0) return [...rows];
  const runs = await db
    .select({ id: action.id, kind: action.kind, status: action.status })
    .from(action)
    .where(inArray(action.id, setups));
  const byId = new Map(runs.map((run) => [run.id, run]));
  return rows.filter((row) => holdsChannel(row, byId.get(settingUp(row) ?? 0)));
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
      kind: eventChannel.kind,
    })
    .from(eventChannel)
    .innerJoin(event, eq(event.id, eventChannel.eventSessionId))
    .leftJoin(eventMessage, summaryMark)
    .where(
      and(
        eq(eventChannel.channelId, channelId),
        inArray(eventChannel.kind, [...TRACKED_KINDS]),
        inArray(event.state, [...RESERVING_STATES]),
      ),
    );
  if (holders.length === 0) return null;
  const [holder] = await liveEvents(tx, holders);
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
  readonly now: Date;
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

const columns = (...list: readonly AnyPgColumn[]) =>
  sql.join(
    list.map((column) => sql.identifier(column.name)),
    sql`, `,
  );

export async function createDraft(
  tx: Tx,
  draft: NewDraft,
): Promise<DraftResult> {
  const holder = await reserveChannel(tx, draft.channelId);
  if (holder !== null) return { kind: "reserved", holder };
  const [host] = await ensureUsers(tx, [draft.host]);
  if (host === undefined) throw new Error("The host's user was not saved");
  const now = sql`(${draft.now.toISOString()}::timestamptz at time zone 'UTC')`;
  const { rows } = await tx.execute<{ id: number; tierName: string }>(sql`
    with tier as (
      select ${eventTier.id} as id, ${eventTier.name} as name
      from ${eventTier}
      where ${eventTier.code} = ${draft.tierCode}
    ), created as (
      insert into ${event} (${columns(
        event.hostUserId,
        event.eventTierId,
        event.threadId,
        event.name,
        event.state,
        event.expectedEventDuration,
        event.createdAt,
        event.updatedAt,
      )})
      select ${host.id}, tier.id, ${pendingThreadId(draft.actionId)},
        ${draft.name}, 'DRAFT', ${draft.expectedDuration}::int, ${now}, ${now}
      from tier
      returning ${sql.identifier(event.id.name)}
    ), parent as (
      insert into ${eventChannel} (${columns(
        eventChannel.eventSessionId,
        eventChannel.channelId,
        eventChannel.kind,
        eventChannel.addedByUserId,
        eventChannel.createdAt,
        eventChannel.updatedAt,
      )})
      select created.id, ${draft.channelId}, 'PARENT_VC', ${host.id},
        ${now}, ${now}
      from created
    )
    select created.id, tier.name as "tierName" from created, tier
  `);
  const [created] = rows;
  if (created === undefined) return { kind: "unknownTier" };
  return {
    kind: "created",
    eventId: created.id,
    hostUserId: host.id,
    tierName: created.tierName,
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
  const saved = tx
    .$with("saved")
    .as(
      tx
        .update(event)
        .set({ threadId: thread.threadId })
        .where(eq(event.id, thread.eventId))
        .returning({ id: event.id }),
    );
  const channel = tx.$with("channel").as(
    tx
      .insert(eventChannel)
      .values({
        eventSessionId: thread.eventId,
        channelId: thread.threadId,
        kind: "EVENT_THREAD",
        addedByUserId: thread.addedByUserId,
      })
      .onConflictDoNothing({
        target: [eventChannel.eventSessionId, eventChannel.channelId],
      }),
  );
  await tx
    .with(saved, channel)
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
    readonly threadReady?: boolean;
  },
) {
  assertEventTransition(change.from, change.to);
  const [row] = await db
    .update(event)
    .set({ ...change.set, state: change.to })
    .where(
      and(
        eq(event.id, change.eventId),
        eq(event.state, change.from),
        change.threadReady === true
          ? notLike(event.threadId, `${PENDING_THREAD}%`)
          : undefined,
      ),
    )
    .returning({
      id: event.id,
      name: event.name,
      startedAt: event.startedAt,
      expectedEventDuration: event.expectedEventDuration,
    });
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

export interface PingClaim {
  readonly name: string;
  readonly threadId: string;
  readonly parentChannelId: string;
}

export async function claimPing(
  db: Queryable,
  eventId: number,
  at: Date,
): Promise<PingClaim | undefined> {
  const parent = db
    .select({ channelId: eventChannel.channelId })
    .from(eventChannel)
    .where(
      and(
        eq(eventChannel.eventSessionId, eventId),
        eq(eventChannel.kind, "PARENT_VC"),
      ),
    )
    .limit(1);
  const [row] = await db
    .update(event)
    .set({ eventPingSentAt: at })
    .where(
      and(
        eq(event.id, eventId),
        eq(event.state, "ACTIVE"),
        isNull(event.eventPingSentAt),
        exists(parent),
      ),
    )
    .returning({
      name: event.name,
      threadId: event.threadId,
      parentChannelId: sql<string>`(${parent})`,
    });
  return row;
}

export async function releasePing(
  db: Queryable,
  eventId: number,
  claimedAt: Date,
): Promise<boolean> {
  const released = await db
    .update(event)
    .set({ eventPingSentAt: null })
    .where(and(eq(event.id, eventId), eq(event.eventPingSentAt, claimedAt)))
    .returning({ id: event.id });
  return released.length > 0;
}

export async function pingState(
  db: Queryable,
  eventId: number,
): Promise<
  { readonly state: EventState; readonly sentAt: Date | null } | undefined
> {
  const [row] = await db
    .select({ state: event.state, sentAt: event.eventPingSentAt })
    .from(event)
    .where(eq(event.id, eventId));
  return row;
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

export const storedTiers = (db: Db) =>
  db
    .select({ code: eventTier.code, meritAmount: meritType.meritAmount })
    .from(eventTier)
    .innerJoin(meritType, eq(meritType.id, eventTier.meritTypeId));
