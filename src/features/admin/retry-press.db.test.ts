import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { z } from "zod";
import { ACTION_BUTTONS } from "../../incidents/action-buttons.ts";
import { defineAction } from "../../actions/steps.ts";
import { action } from "../../db/schema/index.ts";
import {
  createTestDatabase,
  type TestDatabase,
} from "../../db/testing/test-database.ts";
import { customId } from "../../discord/custom-id.ts";
import { createTestApp, TEST_START, type TestApp } from "../../testing/app.ts";
import { buttonInteraction } from "../../testing/interaction.ts";
import { retryPressAction } from "./actions.ts";

const ERROR_CHANNEL = "300000000000000009";

const award = defineAction({
  kind: "test.award",
  input: z.object({ userId: z.string() }),
  async run(ctx, { userId }) {
    await ctx.step("role", () => ctx.discord.addRole(userId, "900", "test"), {
      label: "Badge role",
    });
  },
});

let database: TestDatabase;
let bot: TestApp | undefined;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterEach(async () => {
  await bot?.app.actions.stop();
  bot?.stop();
});

afterAll(async () => {
  await database.drop();
});

test("two Retry presses queue a failed action once and mark its post once", async () => {
  bot = await createTestApp({
    db: database.db,
    actions: [award, retryPressAction],
    env: { ERROR_CHANNEL_ID: ERROR_CHANNEL },
  });
  const [failed] = await database.db
    .insert(action)
    .values({
      kind: award.kind,
      payload: { userId: "1" },
      source: "system",
      status: "FAILED",
      attempts: 5,
      steps: {
        role: {
          status: "failed",
          label: "Badge role",
          reason: "Discord did not respond.",
          kind: "temporary",
          seq: 0,
        },
      },
      report: {
        headline: "Not done.",
        lines: [],
        status: "FAILED",
        cause: "temporary",
      },
      runAt: TEST_START,
      finishedAt: TEST_START,
    })
    .returning();
  const id = failed!.id;
  const presses = [1, 2].map(() =>
    buttonInteraction(customId(ACTION_BUTTONS.retry, id, 0)),
  );
  for (const press of presses) {
    await bot.app.actions.record(
      { ...press.ix, args: [String(id), "0"] },
      retryPressAction,
    );
  }
  await bot.app.actions.drain();

  const [row] = await database.db
    .select({ retries: action.retries })
    .from(action)
    .where(eq(action.id, id));
  expect(row?.retries).toBe(1);
  const edits = bot.discord.calls.filter((c) => c.method === "editMessage");
  expect(edits).toHaveLength(1);
  expect(edits[0]?.args.slice(0, 2)).toEqual([
    ERROR_CHANNEL,
    presses[0]?.ix.messageId,
  ]);
  expect(JSON.stringify(edits[0]?.args[2])).toContain("Retried by <@");
  const replies = bot.discord.calls
    .filter((c) => c.method === "followUp")
    .map((c) => JSON.stringify(c.args[1]))
    .toSorted();
  expect(replies).toHaveLength(2);
  expect(replies[1]).toContain(
    `A-${id} was already retried since this post and is queued or running.`,
  );
  expect(replies[0]).toContain(`A-${id} is queued again.`);
});
