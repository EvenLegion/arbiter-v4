import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Log } from "../log.ts";
import * as schema from "./schema/index.ts";

export type Schema = typeof schema;

export type Db = NodePgDatabase<Schema> & {
  readonly $client: Pool;
  statements(): number;
  close(): Promise<void>;
};

export const DEADLINES = {
  connectionTimeoutMillis: 10_000,
  query_timeout: 30_000,
  statement_timeout: 30_000,
  keepAlive: true,
} as const;

const TRANSACTION_CONTROL = /^\s*(begin|commit|rollback|savepoint|release)\b/i;

export function createDb(
  connectionString: string,
  options: { readonly log: Log; readonly max?: number },
): Db {
  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    ...DEADLINES,
  });
  pool.on("error", (error) => {
    options.log.error(
      { err: error },
      "An idle database connection failed; the pool replaces it",
    );
  });
  let statements = 0;
  const db = drizzle({
    client: pool,
    schema,
    logger: {
      logQuery: (query) => {
        if (!TRANSACTION_CONTROL.test(query)) statements += 1;
      },
    },
  });
  return Object.assign(db, {
    statements: () => statements,
    close: () => pool.end(),
  });
}
