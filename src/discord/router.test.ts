import { createIncidents } from "../incidents/reporter.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserError } from "../actions/errors.ts";
import { createActions } from "../actions/worker.ts";
import type { App } from "../app.ts";
import { settableClock } from "../clock.ts";
import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { createDivisionCache } from "../features/members/divisions.ts";
import { createLog } from "../log.ts";
import {
  autocompleteInteraction,
  buttonInteraction,
  commandInteraction,
  type Response,
} from "../testing/interaction.ts";
import { FakeDiscord } from "./fake.ts";
import type { CommandInteraction, Interaction } from "./interactions.ts";
import { DiscordError } from "./port.ts";
import { DEV_ONLY } from "./replies.ts";
import {
  AUTOCOMPLETE_DEADLINE_MS,
  type Authorize,
  createRouter,
  type RecordAction,
  UNAVAILABLE_TEXT,
} from "./router.ts";
import { autocomplete, button, command, type Route } from "./routes.ts";
import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { LIST_BROKEN, LIST_UNAVAILABLE, PICK_FROM_LIST } from "./replies.ts";

function setup(
  routes: Route[],
  authorize: Authorize = () => true,
  env: Record<string, string> = {},
) {
  const clock = settableClock(new Date("2026-12-08T00:00:00Z"));
  const log = createLog("silent");
  const db = createDb("postgres://x/y", { log });
  const config = loadConfig({
    DATABASE_URL: "postgres://x/y",
    DISCORD_FAKE: "1",
    DISCORD_GUILD_ID: "200000000000000001",
    ...env,
  });
  const posted = new FakeDiscord();
  const services = {
    config,
    clock,
    log,
    db,
    discord: new FakeDiscord(),
    divisions: createDivisionCache(db, clock),
    incidents: createIncidents({
      discord: posted,
      clock,
      log,
      channelId: config.channels.error,
    }),
  };
  const app: App = {
    ...services,
    actions: createActions(services, []),
    status: () => {
      throw new Error("status is not used here");
    },
  };
  const journals = new Map<string, Response[]>();
  const recordAction: RecordAction = (ix, action) => {
    journals.get(ix.id)?.push({ method: "recordAction", args: [action.kind] });
    return Promise.resolve();
  };
  const router = createRouter({ app, routes, authorize, recordAction });
  const ingress = (built: { ix: Interaction; responses: Response[] }) => {
    journals.set(built.ix.id, built.responses);
    return router.ingress(built.ix);
  };
  return { ingress, posted };
}

const giveMerit = command({
  name: "staff merits give",
  description: "Give a merit",
  kind: "action",
  action: { kind: "merit.give" },
  reply: "ephemeral",
  requires: "staff",
});

const failing = (error: Error) =>
  command({
    name: "rank",
    description: "Rank",
    kind: "read",
    requires: "member",
    run: () => Promise.reject(error),
  });

describe("ingress", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("acknowledges an action route before recording it", async () => {
    const { ingress } = setup([giveMerit]);
    const built = commandInteraction("staff merits give");
    await ingress(built);
    expect(built.responses).toEqual([
      { method: "deferReply", args: [{ ephemeral: true }] },
      { method: "recordAction", args: ["merit.give"] },
    ]);
  });

  it("records nothing when the acknowledgement fails", async () => {
    const { ingress } = setup([giveMerit]);
    const built = commandInteraction("staff merits give");
    built.failNext("deferReply", new DiscordError("already_acknowledged"));
    await ingress(built);
    expect(built.responses).toEqual([]);
  });

  it("refuses an unauthorised caller without running the handler", async () => {
    const run = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "staff",
      run,
    });
    const { ingress } = setup(
      [rank, giveMerit],
      (_actor, requirement) => requirement === "member",
    );
    for (const name of ["rank", "staff merits give"]) {
      const built = commandInteraction(name);
      await ingress(built);
      expect(built.responses).toEqual([
        {
          method: "reply",
          args: [
            {
              content: "Only staff members can perform this action.",
              ephemeral: true,
            },
          ],
        },
      ]);
    }
    expect(run).not.toHaveBeenCalled();
  });

  const guild = "200000000000000001";
  const other = "200000000000000002";
  it.each([
    [{}, false],
    [{ DEV_GUILD_ID: other }, false],
    [{ DEV_GUILD_ID: guild }, true],
  ])("runs /dev only in the dev guild (%j)", async (env, runs) => {
    const ran = { content: "ran" };
    const run = vi.fn<(ix: CommandInteraction) => Promise<void>>((ix) =>
      ix.reply(ran),
    );
    const dev = command({
      name: "dev members sync",
      description: "Sync",
      kind: "read",
      requires: "staff",
      run,
    });
    const built = commandInteraction("dev members sync");
    await setup([dev], () => true, env).ingress(built);
    const refused = { content: DEV_ONLY, ephemeral: true };
    const reply = runs ? ran : refused;
    expect(built.responses).toEqual([{ method: "reply", args: [reply] }]);
  });

  it("turns a thrown error into a specific ephemeral reply", async () => {
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "member",
      run: () =>
        Promise.reject(
          new UserError("Event is not active.", "Start it first."),
        ),
    });
    const { ingress } = setup([rank]);
    const built = commandInteraction("rank");
    await ingress(built);
    expect(built.responses).toEqual([
      {
        method: "reply",
        args: [
          { content: "Event is not active. Start it first.", ephemeral: true },
        ],
      },
    ]);
  });

  it("answers a rejected reply with an ephemeral failure", async () => {
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "member",
      run: (ix) => ix.reply({ content: "x".repeat(2001) }),
    });
    const { ingress } = setup([rank]);
    const built = commandInteraction("rank");
    built.failNext("reply", new DiscordError("invalid"));
    await ingress(built);
    expect(built.responses).toEqual([
      {
        method: "reply",
        args: [
          {
            content: `Discord refused that request, so nothing was changed. (ref ${built.ix.id})`,
            ephemeral: true,
          },
        ],
      },
    ]);
  });

  it("answers for a handler that sent no response", async () => {
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "member",
      run: () => Promise.resolve(),
    });
    const { ingress } = setup([rank]);
    const built = commandInteraction("rank");
    await ingress(built);
    expect(built.responses).toEqual([
      {
        method: "reply",
        args: [
          {
            content: `I hit a bug and could not do that. Nothing was changed. (ref ${built.ix.id})`,
            ephemeral: true,
          },
        ],
      },
    ]);
  });

  it("reports an unexpected failure to the error channel with the reply's reference, and a refusal not at all", async () => {
    const env = { ERROR_CHANNEL_ID: "300000000000000001" };
    const broken = setup([failing(new Error("boom"))], () => true, env);
    const built = commandInteraction("rank");
    await broken.ingress(built);
    const ref = built.ix.id;
    expect(built.responses[0]?.args[0]).toMatchObject({
      content: `I hit a bug and could not do that. Nothing was changed. I reported it to staff. (ref ${ref})`,
    });
    await vi.waitFor(() => {
      expect(broken.posted.data.messages).toHaveLength(1);
    });
    const posted = JSON.stringify(broken.posted.data.messages[0]?.message);
    expect(posted).toContain("Command failed · /rank");
    expect(posted).toContain(ref);

    const expired = setup([failing(new Error("boom"))], () => true, env);
    const late = commandInteraction("rank");
    late.failNext("reply", new DiscordError("token_expired"));
    await expired.ingress(late);
    await Promise.resolve();
    expect(expired.posted.calls).toEqual([]);

    const refused = setup(
      [failing(new UserError("No.", "Try again."))],
      () => true,
      env,
    );
    await refused.ingress(commandInteraction("rank"));
    await Promise.resolve();
    expect(refused.posted.calls).toEqual([]);
  });

  it("resolves when the reply and the failure reply both fail", async () => {
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "member",
      run: async (ix) => {
        const first = ix.reply({ content: "rank" });
        built.failNext("reply", new DiscordError("unavailable"));
        await first;
      },
    });
    const { ingress } = setup([rank]);
    const built = commandInteraction("rank");
    built.failNext("reply", new DiscordError("unavailable"));
    await expect(ingress(built)).resolves.toBeUndefined();
    expect(built.responses).toEqual([]);
  });

  it("answers an interaction from another guild without running it", async () => {
    const run = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const rank = command({
      name: "rank",
      description: "Rank",
      kind: "read",
      requires: "member",
      run,
    });
    const { ingress } = setup([rank], () => true, {
      DISCORD_GUILD_ID: other,
    });
    const built = commandInteraction("rank");
    await ingress(built);
    expect(run).not.toHaveBeenCalled();
    expect(built.responses).toEqual([
      {
        method: "reply",
        args: [
          {
            content: "This command can only be used in the Even Legion server.",
            ephemeral: true,
          },
        ],
      },
    ]);
  });

  it("answers an unknown custom ID after 1.5 s", async () => {
    vi.useFakeTimers();
    const browse = button({
      id: "rank:browse",
      kind: "read",
      requires: "member",
      run: () => Promise.resolve(),
    });
    const { ingress } = setup([browse]);
    const built = buttonInteraction("v3-review-approve:12");
    const done = ingress(built);
    await vi.advanceTimersByTimeAsync(1499);
    expect(built.responses).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(built.responses).toEqual([
      {
        method: "reply",
        args: [
          {
            content:
              "This button is out of date. Run the command again to get a current one.",
            ephemeral: true,
          },
        ],
      },
    ]);
  });

  it("answers a failed suggestion list with one entry that says so, and refuses that entry", async () => {
    const withEvent = command({
      name: "staff merits give",
      description: "Give a merit",
      options: [
        {
          type: ApplicationCommandOptionType.Integer,
          name: "event",
          description: "Event",
          autocomplete: true,
        },
      ],
      kind: "action",
      action: { kind: "merit.give" },
      reply: "ephemeral",
      requires: "staff",
    });
    const events = autocomplete({
      command: "staff merits give",
      option: "event",
      requires: "staff",
      run: () => Promise.reject(new Error("database is slow")),
    });
    const { ingress } = setup([withEvent, events]);
    const asked = autocompleteInteraction("staff merits give", "event");
    await ingress(asked);
    expect(asked.responses).toEqual([
      { method: "respond", args: [[{ name: LIST_BROKEN, value: 0 }]] },
    ]);

    const picked = commandInteraction("staff merits give", {
      options: { event: 0 },
    });
    await ingress(picked);
    expect(picked.responses).toEqual([
      { method: "reply", args: [{ content: PICK_FROM_LIST, ephemeral: true }] },
    ]);
  });

  it("answers a suggestion list that is still loading before Discord's deadline", async () => {
    vi.useFakeTimers();
    const events = autocomplete({
      command: "staff merits give",
      option: "event",
      requires: "staff",
      run: () => new Promise(() => undefined),
    });
    const { ingress } = setup([events]);
    const asked = autocompleteInteraction("staff merits give", "event");
    const done = ingress(asked);
    await vi.advanceTimersByTimeAsync(AUTOCOMPLETE_DEADLINE_MS);
    await done;
    expect(asked.responses).toEqual([
      {
        method: "respond",
        args: [[{ name: LIST_UNAVAILABLE, value: UNAVAILABLE_TEXT }]],
      },
    ]);
  });
});
