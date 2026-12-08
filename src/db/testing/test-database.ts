import { inject } from "vitest";
import { createLog } from "../../log.ts";
import { createDb, type Db } from "../client.ts";
import { testDatabaseName } from "../disposable.ts";
import {
  createDatabase,
  databaseUrl,
  dropDatabase,
  randomTag,
} from "./server.ts";

export type TestDatabase = {
  readonly name: string;
  readonly url: string;
  readonly db: Db;
  drop(): Promise<void>;
};

export async function createTestDatabase(
  options: { readonly empty?: boolean } = {},
): Promise<TestDatabase> {
  const name = testDatabaseName("clone", new Date(), randomTag());
  await createDatabase(name, options.empty ? undefined : inject("dbTemplate"));
  const url = databaseUrl(name);
  const db = createDb(url, { max: 4, log: createLog("silent") });
  return {
    name,
    url,
    db,
    drop: async () => {
      await db.close();
      await dropDatabase(name);
    },
  };
}
