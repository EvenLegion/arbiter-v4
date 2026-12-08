import { readdir, readFile } from "node:fs/promises";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import {
  BASELINE_TAG,
  MIGRATIONS_FOLDER,
  readMigrations,
  readV3Checksums,
  sha256,
  V3_BASELINE_FOLDER,
} from "../src/db/migrate.ts";
import * as schema from "../src/db/schema/index.ts";
import {
  controlsItsTransaction,
  forbiddenStatements,
  v3Enums,
} from "./migrations.ts";

const problems: string[] = [];

const checksums = await readV3Checksums();
const baselineNames = (await readdir(V3_BASELINE_FOLDER))
  .filter((name) => /^\d{14}_/.test(name))
  .toSorted();
const baselineFiles = await Promise.all(
  baselineNames.map((name) =>
    readFile(new URL(`${name}/migration.sql`, V3_BASELINE_FOLDER), "utf8"),
  ),
);
if (baselineNames.join() !== Object.keys(checksums).toSorted().join()) {
  problems.push(
    "db/v3-baseline/ folders and checksums.json list different migrations",
  );
}
for (const [index, name] of baselineNames.entries()) {
  if (sha256(baselineFiles[index] ?? "") !== checksums[name]) {
    problems.push(
      `db/v3-baseline/${name}/migration.sql does not match its checksum`,
    );
  }
}

const migrations = await readMigrations();
const [baseline, ...later] = migrations;
if (baseline?.tag !== BASELINE_TAG) {
  problems.push(`the first migration must be ${BASELINE_TAG}`);
} else if (baseline.sql !== baselineFiles.join("")) {
  problems.push(
    `${BASELINE_TAG}.sql is not db/v3-baseline/*/migration.sql concatenated in order`,
  );
}

for (const [index, migration] of migrations.entries()) {
  if (Number.parseInt(migration.tag, 10) !== index) {
    problems.push(
      `meta/_journal.json lists ${migration.tag} at position ${index}; tags must number from 0000 in journal order`,
    );
  }
}

const journalled = new Set(migrations.map((m) => `${m.tag}.sql`));
for (const file of await readdir(MIGRATIONS_FOLDER)) {
  if (file.endsWith(".sql") && !journalled.has(file)) {
    problems.push(`db/migrations/${file} is not in meta/_journal.json`);
  }
}

const enums = v3Enums(baselineFiles.join(""));
for (const migration of later) {
  if (controlsItsTransaction(migration.sql)) {
    problems.push(
      `db/migrations/${migration.tag}.sql controls its own transaction or builds an index CONCURRENTLY; the runner applies every migration in one transaction (ADR 0005).`,
    );
  }
  for (const found of forbiddenStatements(migration.sql, enums)) {
    problems.push(
      `db/migrations/${migration.tag}.sql ${found}. Migrations only add; a contract migration starts with a "-- contract: <release>" header (ADR 0005).`,
    );
  }
}

const snapshotFile = `meta/${String(migrations.length - 1).padStart(4, "0")}_snapshot.json`;
const snapshot = JSON.parse(
  await readFile(new URL(snapshotFile, MIGRATIONS_FOLDER), "utf8"),
) as Parameters<typeof generateMigration>[0];
const pending = await generateMigration(
  snapshot,
  generateDrizzleJson(schema, snapshot.id),
);
if (pending.length > 0) {
  problems.push(
    `src/db/schema/ differs from the last migration; run pnpm db:generate. It would generate:\n${pending.map((line) => `    ${line.trim()}`).join("\n")}`,
  );
}

if (problems.length > 0) {
  console.error("Migration check failed:");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
