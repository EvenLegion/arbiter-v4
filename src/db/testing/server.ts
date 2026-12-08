import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { testAdminUrl } from "../../config.ts";
import { isDisposable, shouldSweep, TEST_PREFIX } from "../disposable.ts";

export const randomTag = () => randomBytes(4).toString("hex");

export function databaseUrl(name: string, adminUrl = testAdminUrl()): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export async function withAdmin<T>(
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({
    connectionString: testAdminUrl(),
    connectionTimeoutMillis: 2_000,
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function createDatabase(
  name: string,
  template?: string,
): Promise<void> {
  const from = template === undefined ? "" : ` template ${quote(template)}`;
  await withAdmin((admin) =>
    admin.query(`create database ${quote(name)}${from}`),
  );
}

export async function dropDatabase(name: string): Promise<void> {
  if (!isDisposable(name)) {
    throw new Error(
      `Refusing to drop ${name}: it is not a test or dev database`,
    );
  }
  await withAdmin((admin) =>
    admin.query(`drop database if exists ${quote(name)} with (force)`),
  );
}

export async function listTestDatabases(): Promise<string[]> {
  const result = await withAdmin((admin) =>
    admin.query<{ datname: string }>(
      "select datname from pg_database where starts_with(datname, $1) order by datname",
      [TEST_PREFIX],
    ),
  );
  return result.rows.map((row) => row.datname);
}

export async function sweep(now: Date): Promise<string[]> {
  const stale = (await listTestDatabases()).filter((name) =>
    shouldSweep(name, now),
  );
  for (const name of stale) await dropDatabase(name);
  return stale;
}
