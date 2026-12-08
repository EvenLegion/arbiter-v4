import type { TestProject } from "vitest/node";
import { createdAt, testDatabaseName } from "../disposable.ts";
import { migrate, readMigrations, sha256 } from "../migrate.ts";
import {
  createDatabase,
  databaseUrl,
  listTestDatabases,
  randomTag,
  sweep,
  withAdmin,
} from "./server.ts";

declare module "vitest" {
  export interface ProvidedContext {
    dbTemplate: string;
  }
}

const REUSE_TEMPLATE_MS = 12 * 60 * 60 * 1000;

export async function templateHash(): Promise<string> {
  const migrations = await readMigrations();
  return sha256(migrations.map((m) => `${m.tag}:${m.hash}`).join("\n")).slice(
    0,
    12,
  );
}

async function findTemplate(hash: string, now: Date) {
  const fresh = (await listTestDatabases()).filter((name) => {
    const created = createdAt(name);
    return (
      name.includes(`_t${hash}_`) &&
      created !== undefined &&
      now.getTime() - created.getTime() < REUSE_TEMPLATE_MS
    );
  });
  return fresh.at(-1);
}

async function buildTemplate(hash: string, now: Date): Promise<string> {
  const build = testDatabaseName("build", now, randomTag());
  const template = testDatabaseName("template", now, `${hash}_${randomTag()}`);
  await createDatabase(build);
  await migrate(databaseUrl(build));
  await withAdmin(async (admin) => {
    await admin.query(`alter database "${build}" with allow_connections false`);
    await admin.query(`alter database "${build}" rename to "${template}"`);
  });
  return template;
}

export default async function setup(project: TestProject): Promise<void> {
  const now = new Date();
  await sweep(now);
  const hash = await templateHash();
  const template =
    (await findTemplate(hash, now)) ?? (await buildTemplate(hash, now));
  project.provide("dbTemplate", template);
}
