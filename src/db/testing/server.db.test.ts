import { Client } from "pg";
import { expect, test } from "vitest";
import { testAdminUrl } from "../../config.ts";

test("the test server answers a query", async () => {
  const client = new Client({
    connectionString: testAdminUrl(),
    connectionTimeoutMillis: 2_000,
  });
  await client.connect();
  try {
    const result = await client.query<{ one: number }>("select 1 as one");
    expect(result.rows).toEqual([{ one: 1 }]);
  } finally {
    await client.end();
  }
});
