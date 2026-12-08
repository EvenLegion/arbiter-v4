import { ApplicationCommandOptionType as Option } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import { command, commandJson, group, guildCommands } from "./routes.ts";

const action = { kind: "sample" };

describe("commandJson", () => {
  it("nests subcommand groups under their command", () => {
    const member = {
      type: Option.User,
      name: "member",
      description: "Who",
      required: true,
    } as const;
    const json = commandJson([
      command({
        name: "rank",
        description: "Your rank",
        kind: "read",
        requires: "member",
        run: () => Promise.resolve(),
      }),
      group({ name: "staff", description: "Staff tools" }),
      group({ name: "staff merits", description: "Merits" }),
      command({
        name: "staff merits give",
        description: "Give a merit",
        options: [member],
        kind: "action",
        action,
        reply: "ephemeral",
        requires: "staff",
      }),
      command({
        name: "staff actions",
        description: "Recent actions",
        kind: "read",
        requires: "staff",
        run: () => Promise.resolve(),
      }),
    ]);
    expect(json).toEqual([
      { type: 1, name: "rank", description: "Your rank", options: [] },
      {
        type: 1,
        name: "staff",
        description: "Staff tools",
        options: [
          {
            type: Option.SubcommandGroup,
            name: "merits",
            description: "Merits",
            options: [
              {
                type: Option.Subcommand,
                name: "give",
                description: "Give a merit",
                options: [member],
              },
            ],
          },
          {
            type: Option.Subcommand,
            name: "actions",
            description: "Recent actions",
            options: [],
          },
        ],
      },
    ]);
  });

  it("refuses a group with no description", () => {
    const give = command({
      name: "staff merits give",
      description: "Give",
      kind: "action",
      action,
      reply: "ephemeral",
      requires: "staff",
    });
    expect(() =>
      commandJson([group({ name: "staff", description: "Staff" }), give]),
    ).toThrow(/"staff merits"/);
  });
});

describe("guildCommands", () => {
  const routes = [
    group({ name: "dev", description: "Dev tools" }),
    command({
      name: "dev members",
      description: "Sync members",
      kind: "read",
      requires: "staff",
      run: () => Promise.resolve(),
    }),
    command({
      name: "rank",
      description: "Your rank",
      kind: "read",
      requires: "member",
      run: () => Promise.resolve(),
    }),
  ];
  const names = (guilds: Parameters<typeof guildCommands>[1]) =>
    guildCommands(routes, guilds).map((json) => json.name);

  it("registers /dev only when the guild is the dev guild", () => {
    expect(names({ guildId: "1", devGuildId: "1" })).toEqual(["rank", "dev"]);
    expect(names({ guildId: "1", devGuildId: "2" })).toEqual(["rank"]);
    expect(names({ guildId: "1", devGuildId: undefined })).toEqual(["rank"]);
  });
});
