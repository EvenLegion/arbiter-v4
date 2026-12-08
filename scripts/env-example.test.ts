import { expect, test } from "vitest";
import { checkEnvExample } from "./env-example.ts";

const declared = ["DATABASE_URL", "DISCORD_TOKEN", "LOG_LEVEL"];

const example = [
  "# Copy to .env.",
  "",
  "DATABASE_URL=postgres://localhost/arbiter_dev",
  "DISCORD_TOKEN=",
  "LOG_LEVEL=info",
].join("\n");

test("finds no problems when the example lists exactly the declared vars", () => {
  expect(checkEnvExample(declared, example)).toEqual([]);
});

test("reads export lines, spaces around the equals sign and Windows line endings", () => {
  const text = [
    "export DATABASE_URL=postgres://localhost/arbiter_dev",
    "  DISCORD_TOKEN = ",
    "LOG_LEVEL=info",
  ].join("\r\n");

  expect(checkEnvExample(declared, text)).toEqual([]);
});

test("reports a declared var the example is missing, and treats a commented-out var as missing", () => {
  const text = example
    .replace("LOG_LEVEL=info", "")
    .replace("DISCORD_TOKEN=", "# DISCORD_TOKEN=");

  expect(checkEnvExample(declared, text)).toEqual([
    {
      name: "DISCORD_TOKEN",
      message: "is declared in src/config.ts but missing from .env.example",
    },
    {
      name: "LOG_LEVEL",
      message: "is declared in src/config.ts but missing from .env.example",
    },
  ]);
});

test("reports a var in the example that the config does not declare", () => {
  const text = `${example}\nREDIS_URL=redis://localhost`;

  expect(checkEnvExample(declared, text)).toEqual([
    {
      name: "REDIS_URL",
      message: "is in .env.example but src/config.ts does not declare it",
    },
  ]);
});
