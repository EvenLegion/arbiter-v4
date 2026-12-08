import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, instant, updatedAt } from "./columns.ts";
import { actionItemStatus, actionSource, actionStatus } from "./enums.ts";

export const action = pgTable(
  "Action",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    kind: text().notNull(),
    status: actionStatus().notNull(),
    payload: jsonb().notNull(),
    steps: jsonb().default({}).notNull(),
    actorDiscordUserId: text(),
    source: actionSource().notNull(),
    dedupeKey: text(),
    singletonKey: text(),
    attempts: integer().default(0).notNull(),
    maxAttempts: integer().default(5).notNull(),
    retries: integer().default(0).notNull(),
    retriedByDiscordUserId: text(),
    runAt: instant()
      .notNull()
      .$defaultFn(() => new Date()),
    leaseUntil: instant(),
    workerId: text(),
    cancelRequestedAt: instant(),
    progress: jsonb(),
    report: jsonb(),
    lastError: text(),
    replyToken: text(),
    replyExpiresAt: instant(),
    reportDeliveredVia: text(),
    createdAt: createdAt(),
    startedAt: instant(),
    finishedAt: instant(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("Action_dedupeKey_key").on(table.dedupeKey),
    uniqueIndex("Action_singletonKey_active_key")
      .on(table.singletonKey)
      .where(sql`"status" in ('QUEUED', 'RUNNING')`),
    index("Action_status_runAt_idx").on(table.status, table.runAt),
    index("Action_createdAt_idx").on(table.createdAt),
  ],
);

export const actionItem = pgTable(
  "ActionItem",
  {
    actionId: bigint({ mode: "number" }).notNull(),
    key: text().notNull(),
    status: actionItemStatus().default("PENDING").notNull(),
    note: text(),
    result: jsonb(),
    attempts: integer().default(0).notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({
      name: "ActionItem_pkey",
      columns: [table.actionId, table.key],
    }),
    foreignKey({
      name: "ActionItem_actionId_fkey",
      columns: [table.actionId],
      foreignColumns: [action.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);
