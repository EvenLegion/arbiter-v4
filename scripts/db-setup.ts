import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Client } from "pg";
import {
  DEV_PREFIX,
  devDatabaseName,
  isDevDatabase,
} from "../src/db/disposable.ts";
import { seedDev } from "../db/seed/dev.ts";
import { DEV_GUILD_ROLE_IDS } from "../db/seed/dev-guild.ts";
import { seedReference } from "../db/seed/reference.ts";
import { createDb } from "../src/db/client.ts";
import { migrate } from "../src/db/migrate.ts";
import { createLog } from "../src/log.ts";

const ENV_FILE = new URL("../.env", import.meta.url);
const PLACEHOLDER = "arbiter_dev";
const COMPOSE_URL = `postgres://postgres:postgres@localhost:54329/${PLACEHOLDER}`;

const reset = process.argv.includes("--reset");
const large = process.argv.includes("--large");
const url = new URL(process.env.DATABASE_URL || COMPOSE_URL);
let name = decodeURIComponent(url.pathname.slice(1));

if (name === PLACEHOLDER) {
  const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const checkout = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  name = devDatabaseName(branch, checkout);
  url.pathname = `/${name}`;
  const line = `DATABASE_URL=${url.toString()}`;
  const env = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  writeFileSync(
    ENV_FILE,
    /^DATABASE_URL=.*$/m.test(env)
      ? env.replace(/^DATABASE_URL=.*$/m, line)
      : `${env}${env === "" || env.endsWith("\n") ? "" : "\n"}${line}\n`,
  );
  console.log(`Wrote DATABASE_URL for ${name} to .env`);
}

if (!isDevDatabase(name)) {
  console.error(
    `Refusing to set up ${name}: db:setup only touches databases named ${DEV_PREFIX}*.`,
  );
  process.exit(1);
}

const adminUrl = new URL(url);
adminUrl.pathname = "/postgres";
const admin = new Client({ connectionString: adminUrl.toString() });
await admin.connect();
try {
  if (reset) {
    await admin.query(`drop database if exists "${name}" with (force)`);
    console.log(`Dropped ${name}`);
  }
  const exists = await admin.query(
    "select 1 from pg_database where datname = $1",
    [name],
  );
  if (exists.rowCount === 0) {
    await admin.query(`create database "${name}"`);
    console.log(`Created ${name}`);
  }
} finally {
  await admin.end();
}

const result = await migrate(url.toString());
console.log(
  result.applied.length === 0
    ? `${name} is up to date`
    : `Applied ${result.applied.join(", ")} to ${name}`,
);

const db = createDb(url.toString(), { max: 1, log: createLog("silent") });
try {
  const reference = await seedReference(db, DEV_GUILD_ROLE_IDS);
  const seeded = await seedDev(db, reference, { large });
  console.log(
    `Seeded reference rows${seeded.small ? " and the dev set" : ""}${seeded.large ? " and the large set" : ""} into ${name}`,
  );
} finally {
  await db.close();
}
