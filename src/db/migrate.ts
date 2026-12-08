import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { DEADLINES } from "./client.ts";
import { z } from "zod";

export const MIGRATIONS_FOLDER = new URL(
  "../../db/migrations/",
  import.meta.url,
);
export const V3_BASELINE_FOLDER = new URL(
  "../../db/v3-baseline/",
  import.meta.url,
);
export const BASELINE_TAG = "0000_v3_baseline";
export const HISTORY_TABLE = "_arbiter_migrations";
const HISTORY = `"public"."${HISTORY_TABLE}"`;

export type Migration = {
  readonly tag: string;
  readonly sql: string;
  readonly hash: string;
};

export type Applied = { readonly tag: string; readonly hash: string };

export type PrismaMigration = {
  readonly name: string;
  readonly checksum: string;
  readonly finished: boolean;
  readonly rolledBack: boolean;
};

export type MigrateResult = {
  readonly adopted: boolean;
  readonly applied: readonly string[];
  readonly ahead: readonly string[];
};

export class MigrationError extends Error {}

const journalSchema = z.object({
  entries: z.array(z.object({ tag: z.string().regex(/^\d{4}_[a-z0-9_]+$/) })),
});

const checksumsSchema = z.record(
  z.string(),
  z.string().regex(/^[0-9a-f]{64}$/),
);

export const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

export async function readMigrations(
  folder: URL = MIGRATIONS_FOLDER,
): Promise<Migration[]> {
  const journal = journalSchema.parse(
    JSON.parse(await readFile(new URL("meta/_journal.json", folder), "utf8")),
  );
  return Promise.all(
    journal.entries.map(async ({ tag }) => {
      const sql = await readFile(new URL(`${tag}.sql`, folder), "utf8");
      return { tag, sql, hash: sha256(sql) };
    }),
  );
}

export async function readV3Checksums(
  folder: URL = V3_BASELINE_FOLDER,
): Promise<Record<string, string>> {
  return checksumsSchema.parse(
    JSON.parse(await readFile(new URL("checksums.json", folder), "utf8")),
  );
}

export function prismaDifferences(
  expected: Readonly<Record<string, string>>,
  rows: readonly PrismaMigration[],
): string[] {
  const live = rows.filter((row) => !row.rolledBack);
  const differences: string[] = [];
  for (const row of live) {
    const checksum = expected[row.name];
    if (checksum === undefined) {
      differences.push(`unknown Prisma migration ${row.name}`);
    } else if (row.checksum !== checksum) {
      differences.push(
        `${row.name} has checksum ${row.checksum}, expected ${checksum}`,
      );
    }
    if (!row.finished) differences.push(`${row.name} did not finish`);
  }
  for (const name of Object.keys(expected)) {
    if (!live.some((row) => row.name === name && row.finished)) {
      differences.push(`${name} is not applied`);
    }
  }
  return differences;
}

export function plan(
  local: readonly Migration[],
  recorded: readonly Applied[],
): { pending: Migration[]; ahead: string[] } {
  for (const [index, applied] of recorded.entries()) {
    const migration = local[index];
    if (migration === undefined) {
      return {
        pending: [],
        ahead: recorded.slice(index).map((row) => row.tag),
      };
    }
    if (applied.tag !== migration.tag) {
      throw new MigrationError(
        `The database has migration ${applied.tag} where this code has ${migration.tag}. Refusing to migrate.`,
      );
    }
    if (applied.hash !== migration.hash) {
      throw new MigrationError(
        `Migration ${migration.tag} was edited after it was applied: the database recorded ${applied.hash}, the file is ${migration.hash}. Refusing to migrate.`,
      );
    }
  }
  return { pending: local.slice(recorded.length), ahead: [] };
}

export const MIGRATE_LOCK_WAIT_MS = 30_000;
const LOCK_NOT_AVAILABLE = "55P03";

export async function migrate(
  connectionString: string,
  lockWaitMs = MIGRATE_LOCK_WAIT_MS,
): Promise<MigrateResult> {
  const [migrations, checksums] = await Promise.all([
    readMigrations(),
    readV3Checksums(),
  ]);
  const client = new Client({
    connectionString,
    ...DEADLINES,
  });
  await client.connect();
  try {
    await client.query("begin");
    await takeMigrateLock(client, lockWaitMs);
    const result = await migrateLocked(client, migrations, checksums);
    await client.query("commit");
    return result;
  } finally {
    await client.end();
  }
}

async function takeMigrateLock(
  client: Client,
  lockWaitMs: number,
): Promise<void> {
  await client.query(`set local lock_timeout = ${Math.trunc(lockWaitMs)}`);
  try {
    await client.query(
      "select pg_advisory_xact_lock(hashtext('arbiter:migrate'))",
    );
  } catch (error) {
    if (Reflect.get(Object(error), "code") !== LOCK_NOT_AVAILABLE) throw error;
    throw new Error(
      `Another migration is running: the migration lock was not free after ${lockWaitMs} ms. Find and stop the other migrate or bot start, then try again.`,
      { cause: error },
    );
  }
}

async function migrateLocked(
  client: Client,
  migrations: readonly Migration[],
  checksums: Readonly<Record<string, string>>,
): Promise<MigrateResult> {
  await client.query("set local lock_timeout = '5s'");
  let recorded = await readHistory(client);
  let adopted = false;
  if (recorded.length === 0) {
    adopted = await adoptOrRequireEmpty(client, checksums);
    await client.query(
      `create table if not exists ${HISTORY} (
        "tag" text primary key,
        "hash" text not null,
        "adopted" boolean not null default false,
        "appliedAt" timestamp(3) not null default (now() at time zone 'utc')
      )`,
    );
    const baseline = migrations[0];
    if (adopted && baseline !== undefined) {
      await record(client, baseline, true);
      recorded = [baseline];
    }
  }
  const { pending, ahead } = plan(migrations, recorded);
  for (const migration of pending) {
    await client.query(migration.sql);
    await record(client, migration, false);
  }
  return { adopted, applied: pending.map((m) => m.tag), ahead };
}

async function record(client: Client, migration: Migration, adopted: boolean) {
  await client.query(
    `insert into ${HISTORY} ("tag", "hash", "adopted") values ($1, $2, $3)`,
    [migration.tag, migration.hash, adopted],
  );
}

async function readHistory(client: Client): Promise<Applied[]> {
  const exists = await client.query<{ exists: boolean }>(
    `select to_regclass('public."${HISTORY_TABLE}"') is not null as exists`,
  );
  if (!exists.rows[0]?.exists) return [];
  const rows = await client.query<Applied>(
    `select "tag", "hash" from ${HISTORY} order by "tag"`,
  );
  return rows.rows;
}

async function adoptOrRequireEmpty(
  client: Client,
  checksums: Readonly<Record<string, string>>,
): Promise<boolean> {
  const objects = await client.query<{ name: string }>(
    `select c.relname as name from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
        and c.relname <> $1
     union all
     select t.typname from pg_type t
       join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public' and t.typtype = 'e'
     order by 1`,
    [HISTORY_TABLE],
  );
  const names = objects.rows.map((row) => row.name);
  if (names.length === 0) return false;
  if (!names.includes("_prisma_migrations")) {
    throw new MigrationError(
      `The database is not empty, has no migration history and is not a v3 database (no _prisma_migrations). Refusing to migrate. It holds: ${names.slice(0, 10).join(", ")}${names.length > 10 ? ", …" : ""}`,
    );
  }
  const prisma = await client.query<PrismaMigration>(
    `select migration_name as name, checksum,
            finished_at is not null as finished,
            rolled_back_at is not null as "rolledBack"
       from "public"."_prisma_migrations" order by started_at, migration_name`,
  );
  const differences = prismaDifferences(checksums, prisma.rows);
  if (differences.length > 0) {
    throw new MigrationError(
      `The v3 database does not match db/v3-baseline/checksums.json. Refusing to adopt it:\n${differences.map((line) => `  - ${line}`).join("\n")}`,
    );
  }
  return true;
}
