import {
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, instant, serialId, updatedAt } from "./columns.ts";
import {
  eventReviewDecisionKind,
  eventSessionChannelKind,
  eventSessionMessageKind,
  eventSessionState,
} from "./enums.ts";
import { meritType } from "./merits.ts";
import { user } from "./users.ts";

export const eventTier = pgTable(
  "EventTier",
  {
    id: serialId(),
    code: text().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    meritTypeId: integer().notNull(),
    displayOrder: integer().default(0).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("EventTier_code_key").on(table.code),
    index("EventTier_displayOrder_idx").on(table.displayOrder),
    index("EventTier_meritTypeId_idx").on(table.meritTypeId),
    uniqueIndex("EventTier_name_key").on(table.name),
    foreignKey({
      name: "EventTier_meritTypeId_fkey",
      columns: [table.meritTypeId],
      foreignColumns: [meritType.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
  ],
);

export const event = pgTable(
  "Event",
  {
    id: serialId(),
    hostUserId: text().notNull(),
    eventTierId: integer().notNull(),
    threadId: text().notNull(),
    name: text().notNull(),
    state: eventSessionState().default("DRAFT").notNull(),
    startedAt: instant(),
    endedAt: instant(),
    reviewFinalizedAt: instant(),
    reviewFinalizedByUserId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    eventPingSentAt: instant(),
    expectedEventDuration: integer(),
    trackingLastTickAt: instant(),
    trackedSeconds: integer().default(0).notNull(),
    reviewReadyAt: instant(),
  },
  (table) => [
    index("Event_hostUserId_idx").on(table.hostUserId),
    index("Event_reviewFinalizedByUserId_idx").on(
      table.reviewFinalizedByUserId,
    ),
    index("Event_state_createdAt_idx").on(table.state, table.createdAt),
    index("Event_state_idx").on(table.state),
    index("Event_state_startedAt_idx").on(table.state, table.startedAt),
    uniqueIndex("Event_threadId_key").on(table.threadId),
    foreignKey({
      name: "Event_hostUserId_fkey",
      columns: [table.hostUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "Event_reviewFinalizedByUserId_fkey",
      columns: [table.reviewFinalizedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("set null"),
    foreignKey({
      name: "Event_eventTierId_fkey",
      columns: [table.eventTierId],
      foreignColumns: [eventTier.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
  ],
);

export const eventChannel = pgTable(
  "EventChannel",
  {
    id: serialId(),
    eventSessionId: integer().notNull(),
    channelId: text().notNull(),
    kind: eventSessionChannelKind().notNull(),
    addedByUserId: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("EventChannel_channelId_idx").on(table.channelId),
    uniqueIndex("EventChannel_eventSessionId_channelId_key").on(
      table.eventSessionId,
      table.channelId,
    ),
    index("EventChannel_eventSessionId_idx").on(table.eventSessionId),
    index("EventChannel_eventSessionId_kind_idx").on(
      table.eventSessionId,
      table.kind,
    ),
    foreignKey({
      name: "EventChannel_eventSessionId_fkey",
      columns: [table.eventSessionId],
      foreignColumns: [event.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      name: "EventChannel_addedByUserId_fkey",
      columns: [table.addedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const eventParticipantStat = pgTable(
  "EventParticipantStat",
  {
    id: serialId(),
    eventSessionId: integer().notNull(),
    userId: text().notNull(),
    attendedSeconds: integer().default(0).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("EventParticipantStat_eventSessionId_attendedSeconds_idx").on(
      table.eventSessionId,
      table.attendedSeconds,
    ),
    uniqueIndex("EventParticipantStat_eventSessionId_userId_key").on(
      table.eventSessionId,
      table.userId,
    ),
    index("EventParticipantStat_userId_idx").on(table.userId),
    foreignKey({
      name: "EventParticipantStat_eventSessionId_fkey",
      columns: [table.eventSessionId],
      foreignColumns: [event.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      name: "EventParticipantStat_userId_fkey",
      columns: [table.userId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const eventReviewDecision = pgTable(
  "EventReviewDecision",
  {
    id: serialId(),
    eventSessionId: integer().notNull(),
    targetUserId: text().notNull(),
    decision: eventReviewDecisionKind().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("EventReviewDecision_eventSessionId_decision_idx").on(
      table.eventSessionId,
      table.decision,
    ),
    index("EventReviewDecision_eventSessionId_idx").on(table.eventSessionId),
    uniqueIndex("EventReviewDecision_eventSessionId_targetUserId_key").on(
      table.eventSessionId,
      table.targetUserId,
    ),
    foreignKey({
      name: "EventReviewDecision_eventSessionId_fkey",
      columns: [table.eventSessionId],
      foreignColumns: [event.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      name: "EventReviewDecision_targetUserId_fkey",
      columns: [table.targetUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);

export const eventMessage = pgTable(
  "EventMessage",
  {
    id: serialId(),
    eventSessionId: integer().notNull(),
    kind: eventSessionMessageKind().notNull(),
    channelId: text().notNull(),
    messageId: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("EventMessage_channelId_messageId_key").on(
      table.channelId,
      table.messageId,
    ),
    uniqueIndex("EventMessage_eventSessionId_kind_key").on(
      table.eventSessionId,
      table.kind,
    ),
    foreignKey({
      name: "EventMessage_eventSessionId_fkey",
      columns: [table.eventSessionId],
      foreignColumns: [event.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);
