import type { Client } from "pg";
import { afterEach, expect, test } from "vitest";
import {
  BASELINE_TAG,
  HISTORY_TABLE,
  migrate,
  readMigrations,
  readV3Checksums,
} from "./migrate.ts";
import { describeSchema } from "./testing/describe-schema.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./testing/test-database.ts";
import {
  buildV3Database,
  replayV3,
  withClient,
} from "./testing/v3-database.ts";

const databases: TestDatabase[] = [];

async function emptyDatabase(): Promise<TestDatabase> {
  const database = await createTestDatabase({ empty: true });
  databases.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.drop()));
});

const divisionCodes = async (client: Client) =>
  (await client.query(`select "code" from "Division" order by "code"`)).rows;

const describe = async (client: Client) => ({
  schema: await describeSchema(client),
  divisions: await divisionCodes(client),
});

const historyExists = async (client: Client) =>
  (
    await client.query<{ exists: boolean }>(
      `select to_regclass('public."${HISTORY_TABLE}"') is not null as exists`,
    )
  ).rows[0]?.exists;

test("an empty database migrated by the runner has the same schema as one built by replaying v3's six files", async () => {
  const [replayed, migrated] = await Promise.all([
    emptyDatabase(),
    emptyDatabase(),
  ]);
  const migrations = await readMigrations();
  await replayV3(replayed.url);
  await withClient(replayed.url, async (client) => {
    for (const later of migrations.slice(1)) await client.query(later.sql);
  });

  const result = await migrate(migrated.url);

  expect(result).toEqual({
    adopted: false,
    applied: migrations.map((m) => m.tag),
    ahead: [],
  });
  const [expected, actual] = await Promise.all([
    withClient(replayed.url, describe),
    withClient(migrated.url, describe),
  ]);
  expect(actual.schema.columns.length).toBeGreaterThan(100);
  expect(actual).toEqual(expected);
});

const V3_DATA = `
  insert into "MeritType" ("code", "name", "description", "meritAmount", "isManualAwardable")
    values ('TIER_1', 'Tier 1', 'Tier 1 event', 1, false),
           ('COMMANDER_MERIT', 'Commander Merit', 'By hand', 2, true);
  insert into "EventTier" ("code", "name", "description", "meritTypeId", "updatedAt")
    values ('T1', 'Tier 1', 'Tier 1 event', 1, now());
  insert into "User" ("id", "discordUserId", "discordUsername", "discordNickname", "discordAvatarUrl", "updatedAt")
    values ('0d6c1b5e-0000-4000-8000-000000000001', '100000000000000001', 'one', 'One', '', now()),
           ('0d6c1b5e-0000-4000-8000-000000000002', '100000000000000002', 'two', 'Two', '', now());
  insert into "Event" ("hostUserId", "eventTierId", "threadId", "name", "state", "updatedAt")
    values ('0d6c1b5e-0000-4000-8000-000000000001', 1, '200000000000000001', 'Op', 'FINALIZED_WITH_MERITS', now());
  select setval('"Merit_id_seq"', 41);
  insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "eventSessionId", "updatedAt")
    values ('0d6c1b5e-0000-4000-8000-000000000002', '0d6c1b5e-0000-4000-8000-000000000001', 1, 1, now()),
           ('0d6c1b5e-0000-4000-8000-000000000002', '0d6c1b5e-0000-4000-8000-000000000001', 2, null, now());
  insert into "DivisionMembership" ("userId", "divisionId", "updatedAt")
    select '0d6c1b5e-0000-4000-8000-000000000002', "id", now() from "Division" where "code" = 'AFK';
`;

const snapshot = async (client: Client) => ({
  rows: (
    await client.query(
      `select table_name,
              (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from public.%I', table_name), false, true, '')))[1]::text as n
         from information_schema.tables
        where table_schema = 'public' and table_name <> $1
        order by table_name`,
      [HISTORY_TABLE],
    )
  ).rows,
  sequences: (
    await client.query(
      `select sequencename, last_value from pg_sequences where schemaname = 'public' order by 1`,
    )
  ).rows,
  prisma: (
    await client.query(
      `select * from "_prisma_migrations" order by "migration_name"`,
    )
  ).rows,
});

test("a v3 database is adopted without running 0000, leaving its data and _prisma_migrations alone", async () => {
  const v3 = await emptyDatabase();
  await buildV3Database(v3.url);
  await withClient(v3.url, (client) => client.query(V3_DATA));
  const before = await withClient(v3.url, snapshot);
  const migrations = await readMigrations();

  const first = await migrate(v3.url);
  const second = await migrate(v3.url);

  expect(first).toEqual({
    adopted: true,
    applied: migrations.slice(1).map((m) => m.tag),
    ahead: [],
  });
  expect(second).toEqual({ adopted: false, applied: [], ahead: [] });
  await withClient(v3.url, async (client) => {
    const after = await snapshot(client);
    const v3Tables = new Set(before.rows.map((row) => row.table_name));
    const v3Sequences = new Set(
      before.sequences.map((row) => row.sequencename),
    );
    expect({
      ...after,
      rows: after.rows.filter((row) => v3Tables.has(row.table_name)),
      sequences: after.sequences.filter((row) =>
        v3Sequences.has(row.sequencename),
      ),
    }).toEqual(before);
    const history = await client.query(
      `select "tag", "adopted" from "${HISTORY_TABLE}" order by "tag"`,
    );
    expect(history.rows).toEqual(
      migrations.map((m) => ({ tag: m.tag, adopted: m.tag === BASELINE_TAG })),
    );
  });
});

test("a wrong checksum or an unknown Prisma migration stops the runner with a message naming it", async () => {
  const v3 = await emptyDatabase();
  await buildV3Database(v3.url);

  const edited = "20260808223500_add_event_ping_sent_at";
  const setChecksum = (checksum: string) =>
    withClient(v3.url, (client) =>
      client.query(
        `update "_prisma_migrations" set "checksum" = $1 where "migration_name" = $2`,
        [checksum, edited],
      ),
    );

  await setChecksum("0".repeat(64));
  await expect(migrate(v3.url)).rejects.toThrow(
    `${edited} has checksum ${"0".repeat(64)}`,
  );

  await setChecksum((await readV3Checksums())[edited] ?? "");
  await withClient(v3.url, (client) =>
    client.query(
      `insert into "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name")
         values (gen_random_uuid(), repeat('a', 64), now(), '20261201000000_from_the_future')`,
    ),
  );
  await expect(migrate(v3.url)).rejects.toThrow(
    "unknown Prisma migration 20261201000000_from_the_future",
  );

  expect(await withClient(v3.url, historyExists)).toBe(false);
});

test("two runners on one empty database apply each migration once", async () => {
  const database = await emptyDatabase();
  const migrations = await readMigrations();

  const results = await Promise.all([
    migrate(database.url),
    migrate(database.url),
  ]);

  const applied = results.map((result) => result.applied.length);
  expect(applied.toSorted((a, b) => a - b)).toEqual([0, migrations.length]);
  const history = await withClient(database.url, (client) =>
    client.query(`select "tag" from "${HISTORY_TABLE}" order by "tag"`),
  );
  expect(history.rows).toEqual(migrations.map((m) => ({ tag: m.tag })));
});

test("a migrate that cannot take the migration lock in time fails, saying another migration is running", async () => {
  const database = await emptyDatabase();
  await withClient(database.url, async (holder) => {
    await holder.query("begin");
    await holder.query(
      "select pg_advisory_xact_lock(hashtext('arbiter:migrate'))",
    );
    await expect(migrate(database.url, 200)).rejects.toThrow(
      "Another migration is running",
    );
    await holder.query("rollback");
  });
});
