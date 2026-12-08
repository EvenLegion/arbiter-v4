import { readdir, readFile } from "node:fs/promises";
import { Client } from "pg";
import { readV3Checksums, V3_BASELINE_FOLDER } from "../migrate.ts";

const PRISMA_MIGRATIONS_TABLE = `create table "_prisma_migrations" (
  "id" varchar(36) primary key not null,
  "checksum" varchar(64) not null,
  "finished_at" timestamptz,
  "migration_name" varchar(255) not null,
  "logs" text,
  "rolled_back_at" timestamptz,
  "started_at" timestamptz not null default now(),
  "applied_steps_count" integer not null default 0
)`;

export async function v3MigrationFiles(): Promise<string[]> {
  const names = await readdir(V3_BASELINE_FOLDER);
  return names.filter((name) => /^\d{14}_/.test(name)).toSorted();
}

export async function replayV3(url: string): Promise<void> {
  await withClient(url, async (client) => {
    for (const name of await v3MigrationFiles()) {
      await client.query(
        await readFile(
          new URL(`${name}/migration.sql`, V3_BASELINE_FOLDER),
          "utf8",
        ),
      );
    }
  });
}

export async function buildV3Database(url: string): Promise<void> {
  await replayV3(url);
  const checksums = await readV3Checksums();
  await withClient(url, async (client) => {
    await client.query(PRISMA_MIGRATIONS_TABLE);
    await client.query(
      `insert into "_prisma_migrations"
         ("id", "checksum", "finished_at", "migration_name", "applied_steps_count")
       select gen_random_uuid(), checksum, now(), name, 1
         from jsonb_each_text($1::jsonb) as t(name, checksum)`,
      [JSON.stringify(checksums)],
    );
  });
}

export async function withClient<T>(
  url: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}
