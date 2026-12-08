import { describe, expect, it } from "vitest";
import { V4_NOTE, addedNotes, noteRequired, parseNote } from "./notes.ts";

const note = (body: string, bump = "patch", name = '"arbiter"') =>
  `---\n${name}: ${bump}\n---\n\n${body}\n`;

describe("parseNote", () => {
  it("reads the bump, category and summary", () => {
    expect(
      parseNote("a.md", note("Added: /staff actions list (AV4-10).", "minor")),
    ).toEqual({
      bump: "minor",
      category: "Added",
      summary: "/staff actions list (AV4-10).",
    });
  });

  it("accepts Internal notes and an unquoted package name", () => {
    expect(
      parseNote(
        "a.md",
        note("Internal: Scaffold (AV4-01).", "patch", "arbiter"),
      ),
    ).toMatchObject({ category: "Internal" });
  });

  it("rejects a note without a known category", () => {
    expect(() => parseNote("a.md", note("Kept awards intact."))).toThrow(
      /a\.md.*Added, Changed, Fixed, Removed or Internal/,
    );
    expect(() => parseNote("a.md", note("Feat: Kept awards intact."))).toThrow(
      /Added, Changed/,
    );
  });

  it("rejects a category with nothing after it", () => {
    expect(() => parseNote("a.md", note("Fixed:"))).toThrow(/a\.md/);
  });

  it("rejects a note longer than one line", () => {
    expect(() =>
      parseNote("a.md", note("Fixed: One thing.\n\nAnd another.")),
    ).toThrow(/one line/);
  });

  it("rejects another package or a second one", () => {
    expect(() =>
      parseNote("a.md", note("Fixed: X.", "patch", '"@arbiter/bot"')),
    ).toThrow(/exactly one package/);
    expect(() =>
      parseNote(
        "a.md",
        `---\n"arbiter": patch\n"other": patch\n---\n\nFixed: X.\n`,
      ),
    ).toThrow(/exactly one package/);
  });

  it("rejects major", () => {
    expect(() =>
      parseNote("a.md", note("Removed: Breaking: Dropped X.", "major")),
    ).toThrow(/major/);
  });

  it("accepts major only for the one v4 note", () => {
    expect(parseNote(V4_NOTE.path, note(V4_NOTE.text, "major"))).toMatchObject({
      bump: "major",
      category: "Changed",
    });
    expect(() =>
      parseNote(V4_NOTE.path, note("Changed: Something else.", "major")),
    ).toThrow(/major/);
  });

  it("rejects an unknown bump", () => {
    expect(() => parseNote("a.md", note("Fixed: X.", "huge"))).toThrow(
      /unknown bump/,
    );
  });

  it("rejects a file without frontmatter", () => {
    expect(() => parseNote("a.md", "Fixed: X.\n")).toThrow(/frontmatter/);
  });

  it("reads a note saved with Windows line endings", () => {
    expect(
      parseNote("a.md", note("Fixed: Kept a reply.").replaceAll("\n", "\r\n")),
    ).toMatchObject({ category: "Fixed", summary: "Kept a reply." });
  });
});

describe("noteRequired", () => {
  it("exempts only the version PR's branch", () => {
    expect(noteRequired("changeset-release/main")).toBe(false);
    expect(noteRequired("av4-01-scaffold")).toBe(true);
    expect(noteRequired("changeset-release/other")).toBe(true);
  });
});

describe("addedNotes", () => {
  it("finds added notes, not the README, edits, deletions or subfolders", () => {
    expect(
      addedNotes(
        [
          "A\t.changeset/brave-owls.md",
          "A\t.changeset/README.md",
          "M\t.changeset/old.md",
          "D\t.changeset/gone.md",
          "A\t.changeset/config.json",
          "A\t.changeset/sub/x.md",
        ].join("\n"),
      ),
    ).toEqual([".changeset/brave-owls.md"]);
  });

  it("finds nothing when no note was added, which check-pr rejects", () => {
    expect(addedNotes("")).toEqual([]);
  });
});
