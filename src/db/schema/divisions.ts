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
import { divisionKind } from "./enums.ts";
import { user } from "./users.ts";

export const division = pgTable(
  "Division",
  {
    id: serialId(),
    code: text().notNull(),
    name: text().notNull(),
    kind: divisionKind().notNull(),
    displayNamePrefix: text(),
    showRank: boolean().default(false).notNull(),
    emojiName: text(),
    emojiId: text(),
    discordRoleId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("Division_code_key").on(table.code),
    uniqueIndex("Division_discordRoleId_key").on(table.discordRoleId),
    index("Division_kind_idx").on(table.kind),
    uniqueIndex("Division_name_key").on(table.name),
  ],
);

export const divisionMembership = pgTable(
  "DivisionMembership",
  {
    id: serialId(),
    userId: text().notNull(),
    divisionId: integer().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("DivisionMembership_divisionId_idx").on(table.divisionId),
    uniqueIndex("DivisionMembership_userId_divisionId_key").on(
      table.userId,
      table.divisionId,
    ),
    index("DivisionMembership_userId_idx").on(table.userId),
    foreignKey({
      name: "DivisionMembership_userId_fkey",
      columns: [table.userId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      name: "DivisionMembership_divisionId_fkey",
      columns: [table.divisionId],
      foreignColumns: [division.id],
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
  ],
);
