import { RuleTester } from "oxlint/plugins-dev";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import plugin from "./plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const rule = plugin.rules["no-direct-env"];
const tester = new RuleTester({ cwd: "/repo" });

const named = <Case extends { code: string; filename: string }>(
  test: Case,
) => ({ ...test, name: `${test.filename}: ${test.code}` });

const read = "const url = process.env.DATABASE_URL;";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));

tester.run("no-direct-env", rule, {
  valid: [
    ...[
      { code: read, filename: "src/config.ts" },
      { code: read, filename: "scripts/install-hooks.ts" },
      { code: read, filename: "scripts/release/main.ts" },
      {
        code: "const env = { DATABASE_URL: 'x' }; const url = env.DATABASE_URL;",
        filename: "src/features/merits/store.ts",
      },
      { code: "const cwd = process.cwd();", filename: "src/main.ts" },
      {
        code: "const env = job.process.env;",
        filename: "src/actions/worker.ts",
      },
    ].map(named),
    {
      name: "config, linted from inside src",
      code: read,
      filename: join(repo, "src/config.ts"),
      cwd: join(repo, "src"),
    },
  ],
  invalid: [
    { code: read, filename: "src/main.ts" },
    { code: read, filename: "src/config.test.ts" },
    { code: read, filename: "src/db/testing/test-database.ts" },
    { code: read, filename: "src/features/merits/actions.ts" },
    { code: read, filename: "lint/plugin.ts" },
    { code: read, filename: "vitest.config.ts" },
    {
      code: "const url = process.env['DATABASE_URL'];",
      filename: "src/main.ts",
    },
    { code: "const all = { ...process.env };", filename: "src/main.ts" },
    {
      code: "const url = globalThis.process.env.DATABASE_URL;",
      filename: "src/main.ts",
    },
    { code: "const { env } = process;", filename: "src/main.ts" },
    { code: "import { env } from 'node:process';", filename: "src/main.ts" },
    { code: "import { env as vars } from 'process';", filename: "src/main.ts" },
    { code: "const mode = import.meta.env.MODE;", filename: "src/main.ts" },
  ].map((test) => ({
    ...named(test),
    errors: [{ messageId: "directEnv" }],
  })),
});
