import { readFileSync } from "node:fs";
import { ENV_NAMES } from "../src/config.ts";
import { checkEnvExample } from "./env-example.ts";

const problems = checkEnvExample(
  ENV_NAMES,
  readFileSync(new URL("../.env.example", import.meta.url), "utf8"),
);

if (problems.length > 0) {
  console.error(".env.example and src/config.ts disagree:");
  for (const problem of problems) {
    console.error(`  ${problem.name} ${problem.message}`);
  }
  process.exit(1);
}
