export const PACKAGE = "arbiter";

export const VERSION_BRANCH = "changeset-release/main";

export const V4_NOTE = {
  path: ".changeset/arbiter-v4.md",
  text: "Changed: Arbiter v4, rewritten on durable actions.",
} as const;

export const CATEGORIES = [
  "Added",
  "Changed",
  "Fixed",
  "Removed",
  "Internal",
] as const;

export type Category = (typeof CATEGORIES)[number];
export type Bump = "patch" | "minor" | "major";

export interface Note {
  readonly bump: Bump;
  readonly category: Category;
  readonly summary: string;
}

export class ReleaseError extends Error {}

const NOTE_LINE = new RegExp(`^(${CATEGORIES.join("|")}):\\s+(\\S.*)$`);

const fail = (message: string): never => {
  throw new ReleaseError(message);
};

export function parseNote(path: string, source: string): Note {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]*?)\s*$/.exec(
    source.replaceAll("\r\n", "\n"),
  );
  if (!match) return fail(`${path} needs Changesets frontmatter and a note.`);
  const [, frontmatter = "", body = ""] = match;

  const lines = frontmatter.split("\n").filter(Boolean);
  const entry = /^["']?([^"':]+)["']?:\s*(\w+)$/.exec(lines[0]?.trim() ?? "");
  if (lines.length !== 1 || !entry || entry[1] !== PACKAGE) {
    return fail(`${path} must name exactly one package, "${PACKAGE}".`);
  }
  const bump = entry[2];
  if (bump !== "patch" && bump !== "minor" && bump !== "major") {
    return fail(`${path} has an unknown bump ${JSON.stringify(bump)}.`);
  }

  const text = body.trim();
  if (text.includes("\n")) return fail(`${path} must be one line.`);
  if (bump === "major" && (path !== V4_NOTE.path || text !== V4_NOTE.text)) {
    return fail(
      `${path} uses major. Only the owner chooses a major version; use minor or patch.`,
    );
  }
  const line = NOTE_LINE.exec(text);
  if (!line) {
    return fail(
      `${path} must start with Added, Changed, Fixed, Removed or Internal, then what changed.`,
    );
  }
  const category = CATEGORIES.find((known) => known === line[1]);
  const summary = line[2]?.trim();
  if (!category || !summary)
    return fail(`${path} says nothing after its category.`);
  return { bump, category, summary };
}

export function noteRequired(branch: string): boolean {
  return branch !== VERSION_BRANCH;
}

export function addedNotes(nameStatus: string): string[] {
  return nameStatus.split("\n").flatMap((line) => {
    const [status, path] = line.split("\t");
    return status === "A" &&
      path !== undefined &&
      /^\.changeset\/[^/]+\.md$/.test(path) &&
      path !== ".changeset/README.md"
      ? [path]
      : [];
  });
}
