import { VERSION_BRANCH } from "./release/notes.ts";

export const TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "docs",
  "test",
  "build",
  "ci",
  "chore",
] as const;

const TITLE = new RegExp(
  `^(?:${TYPES.join("|")})(?:\\([a-z0-9-]+\\))?: \\S.* \\(AV4-\\d+\\)$`,
);

export function prTitleProblem(
  title: string,
  branch: string,
): string | undefined {
  if (branch === VERSION_BRANCH) return undefined;
  if (TITLE.test(title)) return undefined;
  return `"${title}" is not a Conventional Commit title with the ticket key, such as "feat(merits): add /staff merits give (AV4-14)". Types: ${TYPES.join(", ")}.`;
}
