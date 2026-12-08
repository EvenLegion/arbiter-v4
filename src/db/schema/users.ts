import { foreignKey, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, instant, updatedAt, uuidId } from "./columns.ts";

export const user = pgTable(
  "User",
  {
    id: uuidId(),
    discordUserId: text().notNull(),
    discordUsername: text().notNull(),
    discordNickname: text().notNull(),
    discordAvatarUrl: text().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    mergedIntoUserId: text(),
    mergedAt: instant(),
  },
  (table) => [
    uniqueIndex("User_discordUserId_key").on(table.discordUserId),
    foreignKey({
      name: "User_mergedIntoUserId_fkey",
      columns: [table.mergedIntoUserId],
      foreignColumns: [table.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
  ],
);
