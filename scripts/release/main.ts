import { execFileSync } from "node:child_process";
import { ReleaseError, addedNotes, noteRequired, parseNote } from "./notes.ts";

const run = (file: string, ...args: string[]): string =>
  execFileSync(file, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new ReleaseError(`${name} is not set.`);
  return value;
};

function checkPullRequest(): void {
  const branch = env("HEAD_REF");
  if (!noteRequired(branch)) {
    console.log(
      `${branch} is the version PR; it uses up notes instead of adding one.`,
    );
    return;
  }
  const base = env("BASE_SHA");
  const head = env("HEAD_SHA");
  const added = addedNotes(
    run(
      "git",
      "diff",
      "--name-status",
      "--no-renames",
      `${base}...${head}`,
      "--",
      ".changeset",
    ),
  );
  if (added.length === 0) {
    throw new ReleaseError(
      "This pull request adds no release note. Add one in .changeset/ (rules in .changeset/README.md).",
    );
  }
  for (const path of added)
    parseNote(path, run("git", "show", `${head}:${path}`));
  console.log(`Release notes look right: ${added.join(", ")}`);
}

const commands: Record<string, () => void> = { "check-pr": checkPullRequest };

try {
  const command = commands[process.argv[2] ?? ""];
  if (!command) throw new ReleaseError("Use check-pr.");
  command();
} catch (error) {
  console.error(error instanceof ReleaseError ? error.message : error);
  process.exitCode = 1;
}
