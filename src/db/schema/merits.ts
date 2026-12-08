import {
  boolean,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, serialId, updatedAt } from "./columns.ts";
import { meritSource, meritTypeCode } from "./enums.ts";
import { event } from "./events.ts";
import { user } from "./users.ts";

export const meritType = pgTable(
  "MeritType",
  {
    id: serialId(),
    code: meritTypeCode().notNull(),
    name: text().notNull(),
    description: text().notNull(),
    meritAmount: integer().notNull(),
    isManualAwardable: boolean().default(false).notNull(),
  },
  (table) => [
    uniqueIndex("MeritType_code_key").on(table.code),
    uniqueIndex("MeritType_name_key").on(table.name),
  ],
);

export const merit = pgTable(
  "Merit",
  {
    id: serialId(),
    userId: text().notNull(),
    awardedByUserId: text().notNull(),
    meritTypeId: integer().notNull(),
    reason: text(),
    eventSessionId: integer(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    points: integer(),
    source: meritSource(),
    retryKey: text(),
  },
  (table) => [
    index("Merit_eventSessionId_idx").on(table.eventSessionId),
    index("Merit_meritTypeId_eventSessionId_userId_idx").on(
      table.meritTypeId,
      table.eventSessionId,
      table.userId,
    ),
    index("Merit_userId_createdAt_idx").on(table.userId, table.createdAt),
    uniqueIndex("Merit_retryKey_key").on(table.retryKey),
    index("Merit_userId_meritTypeId_createdAt_idx").on(
      table.userId,
      table.meritTypeId,
      table.createdAt,
    ),
    foreignKey({
      name: "Merit_userId_fkey",
      columns: [table.userId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "Merit_awardedByUserId_fkey",
      columns: [table.awardedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "Merit_meritTypeId_fkey",
      columns: [table.meritTypeId],
      foreignColumns: [meritType.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "Merit_eventSessionId_fkey",
      columns: [table.eventSessionId],
      foreignColumns: [event.id],
    })
      .onUpdate("cascade")
      .onDelete("set null"),
  ],
);
