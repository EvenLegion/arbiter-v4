import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema/index.ts";

export type Schema = typeof schema;

export type Db = NodePgDatabase<Schema> & {
  readonly $client: Pool;
  statements(): number;
  close(): Promise<void>;
};

const TRANSACTION_CONTROL = /^\s*(begin|commit|rollback|savepoint|release)\b/i;

export function createDb(
  connectionString: string,
  options: { readonly max?: number } = {},
): Db {
  const pool = new Pool({ connectionString, max: options.max ?? 10 });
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
