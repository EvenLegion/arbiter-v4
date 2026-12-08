import type { Client } from "pg";
import { afterEach, expect, test } from "vitest";
import { migrate, readMigrations } from "./migrate.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "./testing/test-database.ts";
import { buildV3Database, withClient } from "./testing/v3-database.ts";

const databases: TestDatabase[] = [];

async function database(empty: boolean): Promise<TestDatabase> {
  const created = await createTestDatabase({ empty });
  databases.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((created) => created.drop()));
});

const USERS = `
  insert into "User" ("id", "discordUserId", "discordUsername", "discordNickname", "discordAvatarUrl", "updatedAt")
    values ('0d6c1b5e-0000-4000-8000-000000000001', '100000000000000001', 'host', 'Host', '', now()),
           ('0d6c1b5e-0000-4000-8000-000000000002', '100000000000000002', 'two', 'Two', '', now()),
           ('0d6c1b5e-0000-4000-8000-000000000003', '100000000000000003', 'three', 'Three', '', now());
`;

const V3_AWARDS = `
  insert into "MeritType" ("code", "name", "description", "meritAmount", "isManualAwardable")
    values ('TIER_0', 'Tier 0', 'Casual Op', 0, false),
           ('TIER_3', 'Tier 3', 'Elite Op', 3, false),
           ('TESSERARIUS_MERIT', 'Tesserarius Merit', 'Tesserarius merit', 4, true),
           ('DEMERIT', 'Demerit', 'Demerit', -1, true);
  insert into "EventTier" ("code", "name", "description", "meritTypeId", "updatedAt")
    values ('TIER_3', 'Tier 3', 'Elite Op', 2, now());
  ${USERS}
  insert into "Event" ("hostUserId", "eventTierId", "threadId", "name", "state", "reviewFinalizedAt", "updatedAt")
    values ('0d6c1b5e-0000-4000-8000-000000000001', 1, '200000000000000001', 'Done', 'FINALIZED_WITH_MERITS', '2026-11-01 21:00:00', now()),
           ('0d6c1b5e-0000-4000-8000-000000000001', 1, '200000000000000002', 'Waiting', 'ENDED_PENDING_REVIEW', null, now());
  insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "eventSessionId", "updatedAt")
    select u."id", '0d6c1b5e-0000-4000-8000-000000000001', t."id", case when t."code" = 'TIER_3' then 1 end, now()
      from "User" u cross join "MeritType" t;
`;

const backfills = async () => {
  const migration = (await readMigrations()).find((m) =>
    m.tag.startsWith("0001_"),
  );
  return (migration?.sql ?? "")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.startsWith("UPDATE"));
};

const state = async (client: Client) => ({
  awards: (
    await client.query(
      `select m."id", m."points", t."meritAmount", m."updatedAt"
         from "Merit" m join "MeritType" t on t."id" = m."meritTypeId" order by m."id"`,
    )
  ).rows,
  events: (
    await client.query(
      `select "id", "reviewReadyAt", "reviewFinalizedAt", "updatedAt" from "Event" order by "id"`,
    )
  ).rows,
});

test("every Merit.points equals its type's amount after migrating a v3 database, and re-running the backfill changes nothing", async () => {
  const v3 = await database(true);
  await buildV3Database(v3.url);
  await withClient(v3.url, (client) => client.query(V3_AWARDS));

  await migrate(v3.url);

  const statements = await backfills();
  expect(statements).toHaveLength(2);
  await withClient(v3.url, async (client) => {
    const after = await state(client);
    expect(after.awards).toHaveLength(12);
    for (const award of after.awards) {
      expect(award.points).toBe(award.meritAmount);
    }
    expect(after.events.map((e) => e.reviewReadyAt)).toEqual([
      after.events[0]?.reviewFinalizedAt,
      null,
    ]);
    expect(after.events[0]?.reviewReadyAt).not.toBeNull();

    for (const statement of statements) {
      expect((await client.query(statement)).rowCount).toBe(0);
    }
    expect(await state(client)).toEqual(after);
  });
});

test("v3-shaped inserts still succeed on Merit and Event, and a User with awards or hosted events cannot be deleted", async () => {
  const { url } = await database(false);
  await withClient(url, async (client) => {
    await client.query(USERS);
    await client.query(
      `insert into "Event" ("hostUserId", "eventTierId", "threadId", "name", "state", "updatedAt")
         select '0d6c1b5e-0000-4000-8000-000000000001', "id", '200000000000000001', 'Op', 'DRAFT', now()
           from "EventTier" where "code" = 'TIER_1'`,
    );
    const inserted = await client.query(
      `insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "reason", "eventSessionId", "updatedAt")
         select '0d6c1b5e-0000-4000-8000-000000000002', '0d6c1b5e-0000-4000-8000-000000000003', "id", 'v3', null, now()
           from "MeritType" where "code" = 'COMMANDER_MERIT'
       returning "points", "source", "retryKey"`,
    );
    expect(inserted.rows).toEqual([
      { points: null, source: null, retryKey: null },
    ]);

    for (const id of [1, 2, 3]) {
      await expect(
        client.query(
          `delete from "User" where "id" = '0d6c1b5e-0000-4000-8000-00000000000${id}'`,
        ),
      ).rejects.toThrow("violates foreign key constraint");
    }
    const counts = await client.query(
      `select (select count(*) from "User")::int as users, (select count(*) from "Merit")::int as awards,
              (select count(*) from "Event")::int as events`,
    );
    expect(counts.rows).toEqual([{ users: 3, awards: 1, events: 1 }]);
  });
});
