import { afterAll, beforeAll, expect, test } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { commandInteraction } from "../../testing/interaction.ts";
import { action } from "../../db/schema/index.ts";
import { createTestApp, TEST_START } from "../../testing/app.ts";
import { adminRoutes } from "./routes.ts";

const at = (minutes: number) =>
  new Date(TEST_START.getTime() + minutes * 60_000);
const row = (status: "QUEUED" | "RUNNING", runAt: Date, kind = "test.x") => ({
  kind,
  status,
  payload: {},
  source: "system" as const,
  runAt,
});

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("/staff status answers with the version, the gateway and the action counts, with the bulk run, from one statement", async () => {
  const bot = await createTestApp({ db: database.db });
  await database.db
    .insert(action)
    .values([
      row("QUEUED", at(-1)),
      row("QUEUED", at(-2)),
      row("QUEUED", at(5)),
      row("RUNNING", at(-3), "event.finalize"),
    ]);
  const route = adminRoutes.find(
    (r) => r.type === "command" && r.name === "staff status",
  );
  if (route?.type !== "command" || route.kind !== "read") {
    throw new Error("no /staff status read route");
  }
  const { ix } = commandInteraction("staff status");
  const before = database.db.statements();
  await route.run(ix, bot.app);
  expect(database.db.statements() - before).toBe(1);
  const reply = bot.discord.calls.find((c) => c.method === "editReply");
  const content = JSON.stringify(reply?.args[1]);
  expect(content).toContain(`Arbiter ${bot.app.status().version}`);
  expect(content).toContain("not connected (FakeDiscord)");
  expect(content).toContain(
    "1 running, 2 queued, 1 waiting to retry; bulk run: A-4",
  );
});
