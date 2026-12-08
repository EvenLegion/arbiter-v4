import { execFileSync } from "node:child_process";

if (process.env.CI) process.exit(0);

try {
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
} catch (error) {
  console.error(
    "Could not install the pre-commit hook. Run `git config core.hooksPath .githooks` in the repository, then `pnpm install` again.",
  );
  throw error;
}
