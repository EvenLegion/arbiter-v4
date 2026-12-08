# Release notes

Every pull request to `main` adds one release note: a Markdown file in this
folder, under any name. CI fails a pull request that adds none, or whose note
breaks the rules below (`scripts/release/notes.ts`). The version PR (branch
`changeset-release/main`) is the exception: it uses up the pending notes
instead. Rules and flow: [ADR 0013](../docs/adr/0013-versioning-and-release.md).

Write the file by hand; `pnpm changeset` is interactive.

```md
---
"arbiter": minor
---

Added: `/staff merits give` records an award and updates the badge role (AV4-14).
```

## The note

- One line, starting with `Added:`, `Changed:`, `Fixed:` or `Removed:` for a
  change members or staff can see, or `Internal:` for one they can't, then what
  changed and the ticket key.
- A change that breaks something staff rely on is never `Internal`. Its note
  says `Breaking:` and names what to do instead:
  `Removed: Breaking: Dropped /merit list; use /merits instead (AV4-30).`
- The frontmatter names exactly one package, `"arbiter"`.

## Choosing the bump

Pick the bump from what the change does to behaviour. The category doesn't
choose it, and neither does size: a large refactor that keeps behaviour is a
`patch`.

- `patch`: fixes and internal changes that keep behaviour.
- `minor`: a new command or option, or behaviour that visibly changes.
- Never `major`. The owner chooses a major version. CI rejects it, except for
  `arbiter-v4.md`, the one note that takes `3.8.0` to `4.0.0`.

## Releasing

The Changesets action keeps a **Version Packages** PR open while `main` holds
notes. Merging it bumps the version, writes `CHANGELOG.md`, tags `vX.Y.Z` and
creates the GitHub release. Changesets never publishes to npm.
