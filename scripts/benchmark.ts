import { count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { Db } from "../src/db/client.ts";
import { DEV_PREFIX, isDevDatabase } from "../src/db/disposable.ts";
import * as schema from "../src/db/schema/index.ts";
import { merit, user } from "../src/db/schema/index.ts";
import {
  meritHistory,
  meritSummary,
  meritTotals,
} from "../src/features/merits/store.ts";
import { rankCounts } from "../src/features/rank/policy.ts";

const RUNS = 20;
const LARGE_SEED_USERS = 3_000;

const url = new URL(process.env.DATABASE_URL ?? "");
const name = decodeURIComponent(url.pathname.slice(1));
if (!isDevDatabase(name)) {
  console.error(
    `Refusing to benchmark ${name || "an unset DATABASE_URL"}: only databases named ${DEV_PREFIX}* are benchmarked. Run pnpm db:setup --large first.`,
  );
  process.exit(1);
}

type Statement = { readonly text: string; readonly params: unknown[] };
let captured: Statement[] = [];
const pool = new Pool({ connectionString: url.toString(), max: 1 });
const db = Object.assign(
  drizzle({
    client: pool,
    schema,
    logger: {
      logQuery: (text, params) => {
        captured.push({ text, params });
      },
    },
  }),
  { statements: () => captured.length, close: () => pool.end() },
) satisfies Db;

async function scenario(label: string, run: () => Promise<unknown>) {
  captured = [];
  await run();
  const statements = [...captured];
  const timings: number[] = [];
  for (let i = 0; i < RUNS; i += 1) {
    const start = performance.now();
    await run();
    timings.push(performance.now() - start);
  }
  timings.sort((a, b) => a - b);
  const at = (q: number) =>
    (timings[Math.min(timings.length - 1, Math.floor(q * timings.length))] ?? 0)
      .toFixed(1)
      .padStart(7);
  console.log(
    `\n## ${label}\n\n${statements.length} statement(s); median ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms over ${RUNS} runs\n`,
  );
  for (const statement of statements) {
    const plan = await pool.query<{ "QUERY PLAN": string }>(
      `explain (analyze, buffers, costs off) ${statement.text}`,
      statement.params,
    );
    console.log("```");
    console.log(plan.rows.map((row) => row["QUERY PLAN"]).join("\n"));
    console.log("```");
  }
}

try {
  const [users] = await db.select({ count: count() }).from(user);
  if ((users?.count ?? 0) < LARGE_SEED_USERS) {
    console.error(
      `${name} has ${users?.count ?? 0} users; run pnpm db:setup --large first.`,
    );
    process.exitCode = 1;
  } else {
    const [awards] = await db.select({ count: count() }).from(merit);
    const [heaviest] = await db
      .select({ discordUserId: user.discordUserId, awards: count() })
      .from(merit)
      .innerJoin(user, eq(user.id, merit.userId))
      .groupBy(user.discordUserId)
      .orderBy(desc(count()))
      .limit(1);
    const target = heaviest?.discordUserId ?? "";
    console.log(
      `# Award store benchmark\n\n${name}: ${users?.count} users, ${awards?.count} awards; the heaviest member has ${heaviest?.awards} awards.`,
    );

    await scenario("All totals", () => meritTotals(db));
    await scenario("One total", () => meritTotals(db, [target]));
    await scenario("History page: summary and first page of 5", async () => {
      await meritSummary(db, target);
      await meritHistory(db, target, { offset: 0, limit: 5 });
    });
    await scenario("Rank counts", async () => {
      const totals = await meritTotals(db);
      return rankCounts([...totals.keys()], totals);
    });
  }
} finally {
  await pool.end();
}
