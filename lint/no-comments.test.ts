import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import plugin from "./plugin.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const rule = plugin.rules["no-comments"];
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("no-comments", rule, {
  valid: [
    "const x = 1;",
    "#!/usr/bin/env node\nconst x = 1;",
    "// oxlint-disable-next-line no-console\nconsole.log(1);",
    "/* oxlint-disable no-console -- the reason */\nconsole.log(1);\n/* oxlint-enable no-console */",
    "// @ts-expect-error: the library's types are wrong\nconst x: number = '1';",
    '/// <reference types="vite/client" />\nconst x = 1;',
  ],
  invalid: [
    {
      code: "// explain\nconst x = 1;",
      output: "const x = 1;",
      errors: [{ messageId: "noComment" }],
    },
    {
      code: "/* explain */ const x = 1;",
      output: " const x = 1;",
      errors: [{ messageId: "noComment" }],
    },
    {
      code: "/**\n * Adds one.\n */\nexport const addOne = (n: number) => n + 1;",
      output: "export const addOne = (n: number) => n + 1;",
      errors: [{ messageId: "noComment" }],
    },
    {
      code: "const x = 1; // trailing\n  // indented\nconst y = 2;",
      output: "const x = 1;\nconst y = 2;",
      errors: [{ messageId: "noComment" }, { messageId: "noComment" }],
    },
    {
      code: "// TODO: oxlint-disable later\nconst x = 1;",
      output: "const x = 1;",
      errors: [{ messageId: "noComment" }],
    },
  ],
});
