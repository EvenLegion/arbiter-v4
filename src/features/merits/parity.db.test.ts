import type { Client } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MERIT_TYPES } from "../../../db/seed/reference.ts";
import { createDb, type Db } from "../../db/client.ts";
import { migrate } from "../../db/migrate.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildV3Database, withClient } from "../../db/testing/v3-database.ts";
import { createLog } from "../../log.ts";
import { tierFor } from "../rank/policy.ts";
import { meritTotals } from "./store.ts";

let v3: TestDatabase;
let db: Db;

beforeAll(async () => {
  v3 = await createTestDatabase({ empty: true });
  await buildV3Database(v3.url);
  db = createDb(v3.url, { max: 1, log: createLog("silent") });
});

afterAll(async () => {
  await db.close();
  await v3.drop();
});

const V3_CATALOG = `
  insert into "MeritType" ("code", "name", "description", "meritAmount", "isManualAwardable")
    select "code"::"MeritTypeCode", "name", "description", "meritAmount", "isManualAwardable"
      from jsonb_to_recordset($1::jsonb)
        as t("code" text, "name" text, "description" text, "meritAmount" int, "isManualAwardable" boolean)
`;

const V3_HISTORY = `
  insert into "User" ("id", "discordUserId", "discordUsername", "discordNickname", "discordAvatarUrl", "updatedAt")
    select gen_random_uuid()::text, (100000000000000000 + n)::text, 'user' || n, 'User ' || n, '', now()
      from generate_series(1, 60) n;
  insert into "EventTier" ("code", "name", "description", "meritTypeId", "updatedAt")
    select 'TIER_1', 'Tier 1', 'Experienced Op', "id", now() from "MeritType" where "code" = 'TIER_1';
  insert into "Event" ("hostUserId", "eventTierId", "threadId", "name", "state", "updatedAt")
    select (select "id" from "User" order by "discordUserId" limit 1), "id", '200000000000000001', 'Op', 'FINALIZED_WITH_MERITS', now()
      from "EventTier";
  insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "eventSessionId", "updatedAt")
    select u."id", u."id", t."id", case when t."code"::text like 'TIER_%' then 1 end, '2026-01-01'
      from "User" u
      cross join "MeritType" t
      cross join lateral generate_series(1, (right(u."discordUserId", 2)::int * (t."id" + 3)) % 9) copy
     where t."code" = 'DEMERIT' or (right(u."discordUserId", 2)::int + t."id") % 4 = 0;
  insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "updatedAt")
    select u."id", u."id", t."id", '2026-01-01'
      from "User" u
      join "MeritType" t on t."code" = 'TESSERARIUS_MERIT'
      cross join generate_series(1, 250)
     where u."discordUserId" = '100000000000000007';
`;

const ROLLBACK_WINDOW_AWARDS = `
  insert into "Merit" ("userId", "awardedByUserId", "meritTypeId", "updatedAt")
    select u."id", u."id", t."id", now()
      from "User" u join "MeritType" t on t."code" in ('DEMERIT', 'TIER_0', 'TIER_3')
     where right(u."discordUserId", 1) = '3';
`;

const V3_STANDINGS = `
  select u."discordUserId", count(*)::int as "awards", coalesce(sum(t."meritAmount"), 0)::int as "total"
    from "Merit" m
    join "MeritType" t on t."id" = m."meritTypeId"
    join "User" u on u."id" = m."userId"
   group by u."discordUserId"
`;

type Standing = { awards: number; total: number; tier: number };

const V3_BADGE_FLOORS = [
  1, 2, 3, 4, 5, 6, 8, 11, 14, 18, 22, 27, 32, 40, 48, 60, 72, 86, 100, 116,
  134, 154, 174, 194, 214, 240, 267, 307, 347, 400, 467, 547, 640, 747, 867,
  1000,
];

const v3RankOf = (total: number) =>
  V3_BADGE_FLOORS.filter((floor) => total >= floor).length;

const rankOf = (total: number) => tierFor(total)?.tier ?? 0;

async function v3Standings(client: Client): Promise<Map<string, Standing>> {
  const { rows } = await client.query<{
    discordUserId: string;
    awards: number;
    total: number;
  }>(V3_STANDINGS);
  return new Map(
    rows.map((r) => [
      r.discordUserId,
      { awards: r.awards, total: r.total, tier: v3RankOf(r.total) },
    ]),
  );
}

async function v4Standings(client: Client): Promise<Map<string, Standing>> {
  const totals = await meritTotals(db);
  const { rows } = await client.query<{
    discordUserId: string;
    awards: number;
  }>(
    `select u."discordUserId", count(*)::int as "awards"
       from "Merit" m join "User" u on u."id" = m."userId" group by u."discordUserId"`,
  );
  return new Map(
    rows.map((r) => {
      const total = totals.get(r.discordUserId) ?? Number.NaN;
      return [
        r.discordUserId,
        { awards: r.awards, total, tier: rankOf(total) },
      ];
    }),
  );
}

test("every member's award count, total and rank match v3 after the backfill, and after v3 inserts awards without points", async () => {
  await withClient(v3.url, async (client) => {
    await client.query(V3_CATALOG, [JSON.stringify(MERIT_TYPES)]);
    await client.query(V3_HISTORY);
  });
  const before = await withClient(v3.url, v3Standings);
  const totals = [...before.values()].map((s) => s.total);
  expect(before.size).toBe(54);
  expect(Math.min(...totals)).toBeLessThan(1);
  expect(new Set([...before.values()].map((s) => s.tier)).size).toBeGreaterThan(
    10,
  );

  await migrate(v3.url);

  await withClient(v3.url, async (client) => {
    const unbackfilled = await client.query(
      `select 1 from "Merit" where "points" is null`,
    );
    expect(unbackfilled.rowCount).toBe(0);
    expect(await v4Standings(client)).toEqual(before);

    await client.query(ROLLBACK_WINDOW_AWARDS);
    const afterRollback = await v3Standings(client);
    expect(afterRollback).not.toEqual(before);
    expect(await v4Standings(client)).toEqual(afterRollback);
  });
});
