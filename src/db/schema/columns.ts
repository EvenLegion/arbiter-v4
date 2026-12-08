import { sql } from "drizzle-orm";
import { serial, text, timestamp } from "drizzle-orm/pg-core";

export const serialId = () => serial().primaryKey();

export const uuidId = () =>
  text()
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

export const instant = () => timestamp({ precision: 3, mode: "date" });

export const createdAt = () =>
  instant()
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull()
    .$defaultFn(() => new Date());

export const updatedAt = () =>
  instant()
    .notNull()
    .$onUpdate(() => new Date());
