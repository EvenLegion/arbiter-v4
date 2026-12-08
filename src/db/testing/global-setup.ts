import { readFile } from "node:fs/promises";
import type { TestProject } from "vitest/node";
import { seedReference } from "../../../db/seed/reference.ts";
import { TEST_ROLE_IDS } from "../../testing/fixtures.ts";
import { createDb } from "../client.ts";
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
import { createLog } from "../../log.ts";

declare module "vitest" {
  export interface ProvidedContext {
    dbTemplate: string;
  }
}

const REUSE_TEMPLATE_MS = 12 * 60 * 60 * 1000;

const TEMPLATE_INPUTS = [
  new URL(import.meta.url),
  new URL("../migrate.ts", import.meta.url),
  new URL("../../../db/seed/reference.ts", import.meta.url),
  new URL("../../testing/fixtures.ts", import.meta.url),
];

export async function templateHash(): Promise<string> {
  const migrations = await readMigrations();
  const seeds = await Promise.all(
    TEMPLATE_INPUTS.map((file) => readFile(file)),
  );
  return sha256(
    [
      ...migrations.map((m) => `${m.tag}:${m.hash}`),
      ...seeds.map((seed) => sha256(seed.toString())),
    ].join("\n"),
  ).slice(0, 12);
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
  const db = createDb(databaseUrl(build), { max: 1, log: createLog("silent") });
  try {
    await seedReference(db, TEST_ROLE_IDS);
  } finally {
    await db.close();
  }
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
