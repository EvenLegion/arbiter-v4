import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { action } from "../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../db/testing/test-database.ts";
import { DiscordError } from "../discord/port.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { createTestApp } from "../testing/app.ts";
import { buildMember } from "../testing/fixtures.ts";
import { applyAndConfirm } from "./reconcile.ts";
import { readSteps } from "./steps.ts";
import { defineAction } from "./steps.ts";

const confirmed: (readonly string[])[] = [];
const notified: string[][] = [];

const giveRole = defineAction({
  kind: "test.give-role",
  input: z.object({
    userIds: z.array(z.string()),
    stored: z.enum(["fan-out", "step"]),
  }),
  bulk: true,
  async run(ctx, input) {
    const items = input.userIds.map((key) => ({ key, label: `<@${key}>` }));
    const confirm = { name: "confirm", label: "Confirm", remedy: "Again." };
    const result = await applyAndConfirm(ctx, items, {
      apply: {
        name: "roles",
        label: "Roles",
        one: (item) => ctx.discord.addRole(item.key, "900", "test"),
      },
      confirm:
        input.stored === "fan-out"
          ? {
              ...confirm,
              stored: "fan-out",
              batch: async (userIds) => {
                confirmed.push(userIds);
              },
            }
          : {
              ...confirm,
              stored: "step",
              all: async (changed) => {
                confirmed.push(changed.map((item) => item.key));
              },
            },
      skipConfirm: (item) => item.key === input.userIds[1],
    });
    notified.push([...(result.confirmed ?? [])]);
  },
});

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

test("applying drops the failed and skipped members, then confirms the rest in stored batches of 20 or as one stored step", async () => {
  const members = Array.from({ length: 26 }, () => buildMember());
  const userIds = members.map((member) => member.userId);
  const discord = new FakeDiscord({ members });
  const bot = await createTestApp({
    db: database.db,
    discord,
    actions: [giveRole],
  });
  const steps = async (stored: "fan-out" | "step") => {
    discord.failNext("addRole", new DiscordError("permission"));
    const row = await bot.app.actions.submit(
      giveRole.kind,
      { userIds, stored },
      { source: "system" },
    );
    await bot.app.actions.drain();
    const [ended] = await database.db
      .select()
      .from(action)
      .where(eq(action.id, row!.id));
    expect(ended?.status).toBe("PARTIAL");
    return readSteps(ended?.steps);
  };

  const fanOut = await steps("fan-out");
  const kept = userIds.slice(2);
  expect(confirmed).toEqual([kept.slice(0, 20), kept.slice(20)]);
  expect(notified).toEqual([kept]);
  expect(fanOut["roles"]).toMatchObject({ status: "done" });
  expect(fanOut["confirm"]).toMatchObject({
    status: "done",
    label: "Confirm (batches of 20)",
    items: { total: 2, done: 2 },
  });

  confirmed.length = 0;
  notified.length = 0;
  const step = await steps("step");
  expect(confirmed).toEqual([kept]);
  expect(notified).toEqual([[]]);
  expect(step["confirm"]).toMatchObject({ status: "done", label: "Confirm" });
  expect(step["confirm"]).not.toHaveProperty("items");
  bot.stop();
});
