import { afterAll, beforeAll, expect, test } from "vitest";
import { event, eventTier, user } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { buildEvent, buildUser } from "../../testing/fixtures.ts";
import { digestIncident, digestSections } from "./digest.ts";

const DAY_MS = 24 * 60 * 60_000;
const NOW = new Date("2026-06-10T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("the daily summary lists a stale draft, an overrun event and an old review in one post, and nothing when nothing waits", async () => {
  const { db } = database;
  expect(digestIncident("2026-06-10", await digestSections(db, NOW))).toBe(
    undefined,
  );

  const [host] = await db.insert(user).values(buildUser()).returning();
  const [tier] = await db.select().from(eventTier).limit(1);
  if (host === undefined || tier === undefined) throw new Error("no fixtures");
  const required = { hostUserId: host.id, eventTierId: tier.id };
  await db.insert(event).values([
    buildEvent(required, {
      name: "Stale draft",
      state: "DRAFT",
      createdAt: daysAgo(2),
    }),
    buildEvent(required, {
      name: "Fresh draft",
      state: "DRAFT",
      createdAt: daysAgo(0.5),
    }),
    buildEvent(required, {
      name: "Long op",
      state: "ACTIVE",
      createdAt: daysAgo(1),
      startedAt: daysAgo(8 / 24),
    }),
    buildEvent(required, {
      name: "Running op",
      state: "ACTIVE",
      createdAt: daysAgo(0.1),
      startedAt: daysAgo(0.1),
    }),
    buildEvent(required, {
      name: "Old review",
      state: "ENDED_PENDING_REVIEW",
      createdAt: daysAgo(5),
      startedAt: daysAgo(5),
      endedAt: daysAgo(4),
    }),
  ]);

  const incident = digestIncident("2026-06-10", await digestSections(db, NOW));

  expect(incident?.key).toBe("digest:2026-06-10");
  expect(incident?.body).toContain("Stale draft");
  expect(incident?.body).toContain("Old review");
  expect(incident?.body).toContain("Long op");
  expect(incident?.body).not.toContain("Fresh draft");
  expect(incident?.body).not.toContain("Running op");
});
