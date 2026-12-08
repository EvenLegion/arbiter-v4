import { pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, updatedAt, uuidId } from "./columns.ts";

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
  },
  (table) => [uniqueIndex("User_discordUserId_key").on(table.discordUserId)],
);
