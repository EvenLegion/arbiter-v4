import {
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { createdAt, instant, serialId, updatedAt, uuidId } from "./columns.ts";
import { apiIntegrationState } from "./enums.ts";
import { user } from "./users.ts";

export const healthcheck = pgTable(
  "Healthcheck",
  {
    id: serialId(),
    randomNumber: integer().notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("Healthcheck_randomNumber_key").on(table.randomNumber),
  ],
);

export const apiIntegration = pgTable(
  "ApiIntegration",
  {
    id: uuidId(),
    name: text().notNull(),
    nameKey: text().notNull(),
    purpose: text().notNull(),
    state: apiIntegrationState().default("ACTIVE").notNull(),
    createdByUserId: text().notNull(),
    updatedByUserId: text().notNull(),
    archivedByUserId: text(),
    archivedAt: instant(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("ApiIntegration_archivedByUserId_idx").on(table.archivedByUserId),
    index("ApiIntegration_createdByUserId_idx").on(table.createdByUserId),
    uniqueIndex("ApiIntegration_nameKey_key").on(table.nameKey),
    index("ApiIntegration_state_createdAt_idx").on(
      table.state,
      table.createdAt,
    ),
    index("ApiIntegration_updatedByUserId_idx").on(table.updatedByUserId),
    foreignKey({
      name: "ApiIntegration_createdByUserId_fkey",
      columns: [table.createdByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "ApiIntegration_updatedByUserId_fkey",
      columns: [table.updatedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "ApiIntegration_archivedByUserId_fkey",
      columns: [table.archivedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
  ],
);

export const apiCredential = pgTable(
  "ApiCredential",
  {
    id: uuidId(),
    integrationId: text().notNull(),
    label: text().notNull(),
    prefix: text().notNull(),
    verifier: text().notNull(),
    scopes: text().array(),
    expiresAt: instant().notNull(),
    createdByUserId: text().notNull(),
    revokedByUserId: text(),
    revokedAt: instant(),
    lastUsedAt: instant(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("ApiCredential_createdByUserId_idx").on(table.createdByUserId),
    index("ApiCredential_expiresAt_idx").on(table.expiresAt),
    index("ApiCredential_integrationId_createdAt_idx").on(
      table.integrationId,
      table.createdAt,
    ),
    uniqueIndex("ApiCredential_prefix_key").on(table.prefix),
    index("ApiCredential_revokedByUserId_idx").on(table.revokedByUserId),
    foreignKey({
      name: "ApiCredential_integrationId_fkey",
      columns: [table.integrationId],
      foreignColumns: [apiIntegration.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "ApiCredential_createdByUserId_fkey",
      columns: [table.createdByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
    foreignKey({
      name: "ApiCredential_revokedByUserId_fkey",
      columns: [table.revokedByUserId],
      foreignColumns: [user.id],
    })
      .onUpdate("cascade")
      .onDelete("restrict"),
  ],
);
