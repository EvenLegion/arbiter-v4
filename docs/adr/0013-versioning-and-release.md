# 0013: Changesets, first release 4.0.0, images on GHCR

Status: accepted 2026-12-08. Changesets, the 4.0.0 starting version and the note rules below are the owner's (Spacesai1or) decisions. The rest of this ADR is the flow built around them.

## Context

The owner wants version management and publishing automated: a version PR, and merging it publishes. Agents write most PRs, so adding a release note must be one small file with no prompt to answer.

## Decision

### Every PR adds a release note

A release note is a changeset: a Markdown file in `.changeset/`, under any name. The rules live in `.changeset/README.md`. Agents write the file by hand; `pnpm changeset` is interactive.

```md
---
"arbiter": minor
---

Added: `/staff merits give` records an award and updates the badge role (AV4-14).
```

- **One line**, starting with `Added:`, `Changed:`, `Fixed:` or `Removed:` for a change members or staff can see, or `Internal:` for one they cannot, then what changed and the ticket key.
- **The bump comes from behaviour, not size.** `patch`: fixes and internal changes that keep behaviour. `minor`: a new command or option, or behaviour that visibly changes.
- **Never `major`.** The owner chooses a major version. The one note that produces 4.0.0 is created in AV4-01.
- A change that breaks something staff rely on is never `Internal`. Its note says `Breaking:` and names what to do instead.

CI fails a pull request that adds no note or whose note breaks these rules (`scripts/release/main.ts check-pr`, with the rules as a pure function and a unit test). The version PR's branch, `changeset-release/main`, is exempt from this check and from the title check.

### The version PR

`.github/workflows/release.yml` runs `changesets/action` on every push to `main`.

1. While `main` holds changesets, the action keeps one PR open, **Version Packages**. It removes the changeset files, bumps `version` in `package.json` and writes `CHANGELOG.md`.
2. Merging that PR leaves no changesets, so the same workflow run takes the publish path: `changeset tag` creates the tag `vX.Y.Z`, and the action pushes it and creates the GitHub release.
3. When a release was published, the same run builds the Docker image and pushes `ghcr.io/evenlegion/arbiter-v4:<version>` and `:latest`, then starts the deploy job ([ADR 0014](0014-deploy-pipeline.md)).

Only a release builds an image, tagged `:<version>`, `:latest` and `:sha-<short sha>` of the release commit. Ordinary pushes to `main` build none: the package is private and the organisation is on GitHub Free, whose 500 MB of private package storage and 1 GB of transfer a month an image per push would use up within days (D52). The rehearsal in AV4-81 builds its images locally.

Configuration (`.changeset/config.json`): no `fixed` group, since there is one package; `privatePackages.tag` is `true`, so `changeset tag` makes the tag; and `changelog` is the built-in generator, so `changeset version` writes `CHANGELOG.md`. The package is `"private": true` and is never published to npm.

No one runs a script to open the release PR: the action keeps it open, because the owner asked for the version PR to be automatic.

Build, publish and deploy run inside the release workflow, conditional on the action's `published` output, because a tag pushed with the default `GITHUB_TOKEN` does not start other workflows.

### Starting at 4.0.0

`package.json` starts at `3.8.0`, v3's last version, with one `major` note: "Changed: Arbiter v4, rewritten on durable actions." The version PR therefore proposes 4.0.0, and every changeset merged before the first release is folded into that one entry.

Nobody merges the version PR until AV4-90 is merged. 4.0.0 is the first complete build. There are no release candidates: what the dev guild test and the cutover rehearsal find ships as 4.0.x, and production starts on the latest version at cutover. Releasing does not deploy until the owner enables it (ADR 0014).

### Titles and merging

PRs are squash-merged. Titles stay in Conventional Commit form with the ticket key, `feat(merits): add /staff merits give (AV4-14)`, so `git log` on `main` reads as a list of tickets. `feat`, `fix`, `perf` and `refactor` need the key (`AV4-n`, or `STE-n` for an audit ticket); `docs`, `test`, `build`, `ci`, `chore` and `style` may leave it out, so a docs fix needs no ticket. CI checks the title (`scripts/check-pr-title.ts`). Titles no longer decide versions; changesets do.

### Token

For CI to run on the version PR, the action needs a token that triggers workflows: a fine-grained token or GitHub App token stored as the `RELEASE_TOKEN` secret, with read and write access to contents and pull requests on this repository. The owner provides it. The workflow uses it when it is set and `GITHUB_TOKEN` otherwise, so nothing else changes when it is added. Until then the PR is created with the default token, which starts no workflow, and its checks are started by hand: a maintainer closes and reopens the version PR after each update, which runs `check` on its latest commit. Tags, GitHub releases and images work the same with either token.

## Consequences

- Cutting a release is "merge the version PR". An agent can do it when asked, or the owner can click it.
- The level and wording of each changelog line are reviewed in the PR that makes the change.
- Two agents never conflict on release notes, because each PR adds its own file.
