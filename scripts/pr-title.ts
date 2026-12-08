import { VERSION_BRANCH } from "./release/notes.ts";

export const KEYED_TYPES = ["feat", "fix", "perf", "refactor"] as const;

export const KEYLESS_TYPES = [
  "docs",
  "test",
  "build",
  "ci",
  "chore",
  "style",
] as const;

const SCOPE = "(?:\\([a-z0-9-]+\\))?";
const KEY = " \\((?:AV4|STE)-\\d+\\)";

const KEYED = new RegExp(`^(?:${KEYED_TYPES.join("|")})${SCOPE}: \\S.*${KEY}$`);

const KEYLESS = new RegExp(
  `^(?:${KEYLESS_TYPES.join("|")})${SCOPE}: \\S(?:.*\\S)?$`,
);

export function prTitleProblem(
  title: string,
  branch: string,
): string | undefined {
  if (branch === VERSION_BRANCH) return undefined;
  if (KEYED.test(title) || KEYLESS.test(title)) return undefined;
  return `"${title}" is not a Conventional Commit title, such as "feat(merits): add /staff merits give (AV4-14)". ${KEYED_TYPES.join(", ")} need the ticket key (AV4-n or STE-n); ${KEYLESS_TYPES.join(", ")} may leave it out.`;
}
