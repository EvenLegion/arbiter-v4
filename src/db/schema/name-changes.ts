import { foreignKey, index, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, instant, serialId, updatedAt } from "./columns.ts";
import { nameChangeRequestStatus } from "./enums.ts";
import { user } from "./users.ts";

export const nameChangeRequest = pgTable(
  "NameChangeRequest",
  {
    id: serialId(),
    requesterUserId: text().notNull(),
    currentName: text().notNull(),
    requestedName: text().notNull(),
    reason: text().notNull(),
    status: nameChangeRequestStatus().default("PENDING").notNull(),
    reviewerUserId: text(),
    reviewedAt: instant(),
    reviewThreadId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("NameChangeRequest_requesterUserId_idx").on(table.requesterUserId),
    index("NameChangeRequest_reviewThreadId_idx").on(table.reviewThreadId),
    index("NameChangeRequest_reviewerUserId_idx").on(table.reviewerUserId),
    index("NameChangeRequest_status_idx").on(table.status),
    foreignKey({
      name: "NameChangeRequest_requesterUserId_fkey",
      columns: [table.requesterUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      name: "NameChangeRequest_reviewerUserId_fkey",
      columns: [table.reviewerUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("set null"),
  ],
);
