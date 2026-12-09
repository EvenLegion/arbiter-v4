import { createIncidents } from "../incidents/reporter.ts";
import { expect, test } from "vitest";
import { z } from "zod";
import { settableClock } from "../clock.ts";
import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { NOT_RECORDED } from "../discord/replies.ts";
import { createRouter } from "../discord/router.ts";
import { command } from "../discord/routes.ts";
import { createDivisionCache } from "../features/members/divisions.ts";
import { createLog } from "../log.ts";
import { commandInteraction } from "../testing/interaction.ts";
import { defineAction } from "./steps.ts";
import { Slots, SLOTS } from "./slots.ts";
import { claimRetryDelay, createActions } from "./worker.ts";

const unused = (): never => {
  throw new Error("status is not used here");
};

function pingRouter() {
  const unreachable = "postgres://127.0.0.1:1/arbiter_test";
  const log = createLog("silent");
  const db = createDb(unreachable, { log });
  const clock = settableClock(new Date("2026-12-08T00:00:00Z"));
  const discord = new FakeDiscord();
  const services = {
    config: loadConfig({
      DATABASE_URL: unreachable,
      DISCORD_FAKE: "1",
      DISCORD_GUILD_ID: "200000000000000001",
    }),
    clock,
    log,
    db,
    discord,
    divisions: createDivisionCache(db, clock),
    incidents: createIncidents({ discord, clock, log, channelId: undefined }),
  };
  const ping = defineAction({
    kind: "test.ping",
    input: z.object({ name: z.string().trim().min(1).optional() }),
    run: async () => "pong",
  });
  const actions = createActions(services, [ping]);
  const router = createRouter({
    app: { ...services, actions, status: unused },
    routes: [
      command({
        name: "ping",
        description: "Ping",
        kind: "action",
        action: ping,
        reply: "ephemeral",
        requires: "member",
      }),
    ],
    authorize: () => true,
    recordAction: actions.record,
  });
  return { router, db, discord };
}

test("a failed insert edits the reply to say nothing was recorded", async () => {
  const { router, db, discord } = pingRouter();
  const built = commandInteraction("ping");

  await router.ingress(built.ix);
  await db.close();

  expect(built.responses).toEqual([
    { method: "deferReply", args: [{ ephemeral: true }] },
  ]);
  expect(discord.calls).toEqual([
    { method: "editReply", args: [built.ix.token, { content: NOT_RECORDED }] },
  ]);
});

test("input the action refuses is answered with the option's name", async () => {
  const { router, db, discord } = pingRouter();
  const built = commandInteraction("ping", { options: { name: "   " } });

  await router.ingress(built.ix);
  await db.close();

  expect(discord.calls).toEqual([
    {
      method: "editReply",
      args: [
        built.ix.token,
        {
          content:
            "`name` must not be empty. Nothing was changed. Try again with a valid value.",
        },
      ],
    },
  ]);
});

test("a running bulk action leaves the other slots to interactive actions", () => {
  const slots = new Slots();
  slots.take(true);

  expect(slots.has(true)).toBe(false);
  expect(slots.has(false)).toBe(true);
  expect(slots.reserveFree()).toEqual({ free: SLOTS - 1, bulkFree: 0 });
});

test("a failed claim is tried again after 5 s, then 30 s, then every 2 minutes", () => {
  expect([1, 2, 3, 4, 10].map(claimRetryDelay)).toEqual([
    5_000, 30_000, 120_000, 120_000, 120_000,
  ]);
});
