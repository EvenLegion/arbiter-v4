import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import plugin from "./plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const rule = plugin.rules["discord-js-only-in-live"];
const tester = new RuleTester({
  cwd: "/repo",
  languageOptions: { parserOptions: { lang: "ts" } },
});

const named = <Case extends { code: string; filename: string }>(
  test: Case,
) => ({ ...test, name: `${test.filename}: ${test.code}` });

const importClient = "import { Client } from 'discord.js';";

tester.run("discord-js-only-in-live", rule, {
  valid: [
    { code: importClient, filename: "src/discord/live/client.ts" },
    {
      code: "import { REST } from '@discordjs/rest';",
      filename: "src/discord/live/rest.ts",
    },
    {
      code: "import type { APIEmbed } from 'discord-api-types/v10';",
      filename: "src/features/merits/view.ts",
    },
    {
      code: "import { createPort } from './discord.ts';",
      filename: "src/features/merits/actions.ts",
    },
  ].map(named),
  invalid: [
    { code: importClient, filename: "src/features/merits/actions.ts" },
    { code: importClient, filename: "src/discord/port.ts" },
    { code: importClient, filename: "src/discord/livery/client.ts" },
    {
      code: "import type { GuildMember } from 'discord.js';",
      filename: "src/features/members/policy.ts",
    },
    {
      code: "import { Routes } from 'discord.js/typings';",
      filename: "src/main.ts",
    },
    {
      code: "import { REST } from '@discordjs/rest';",
      filename: "src/main.ts",
    },
    { code: "export { Client } from 'discord.js';", filename: "src/app.ts" },
    { code: "export * from 'discord.js';", filename: "src/app.ts" },
    {
      code: "const discord = await import('discord.js');",
      filename: "src/main.ts",
    },
  ].map((test) => ({
    ...named(test),
    errors: [{ messageId: "discordJs" }],
  })),
});
