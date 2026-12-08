# From idea to production

How a feature or fix moves through this repository. Each step names who does it.

| # | Step | Who | What happens |
| - | ---- | --- | ------------ |
| 1 | **Grill** | The owner (Spacesai1or) with an agent | Run the grilling skill on the idea until the behaviour, permissions, failure cases and data changes are settled. Record the outcome in the wiki or the issue. |
| 2 | **Ticket** | A maintainer | Write a ticket in the shape used in [tickets.md](plan/tickets.md): scope, acceptance criteria, depends on, size, effort. If the grill changed a term or a decision, the ticket says which glossary entry or ADR to update. |
| 3 | **Implement** | Assigned agent | Work in its own worktree and branch. Read [AGENTS.md](../AGENTS.md), the ADRs and the ticket. Write the tests the ticket lists, and no others. A question that blocks and is not reversible goes to the owner as a GitHub issue or a comment on the PR; the agent carries on with whatever the question does not block. Reversible calls are made and logged in [decisions-for-owner.md](plan/decisions-for-owner.md). |
| 4 | **PR** | Assigned agent | Add a release note ([ADR 0013](adr/0013-versioning-and-release.md)), run `pnpm check`, open the PR with a Conventional Commit title (with the ticket key for `feat`, `fix`, `perf` and `refactor`), then follow CI and reviews on the PR page or with `gh pr checks <n>`. |
| 5 | **Automated review** | CI, Codex, Claude on request | CI runs `check`. Codex reviews every PR against the "Review guidelines" in AGENTS.md. Claude reviews when a maintainer comments `@claude review` ([ADR 0012](adr/0012-automated-code-review.md)). |
| 6 | **Address feedback** | Assigned agent | For each finding and each CI failure: fix it and push, or reply on GitHub with the reason it stands, then resolve the thread. After pushing fixes, ask for a re-review by commenting `@codex review` on the PR. Repeat until nothing P0 or P1 is open. |
| 7 | **Merge** | A maintainer | Squash-merge when, for the latest commit, CI is green and Codex reports no major issues. An architecture-sensitive PR also needs an architecture review. The PR title becomes the commit on `main`. |
| 8 | **Release** | An agent when asked, or the owner | Changesets keeps a **Version Packages** PR open with the next version and changelog. Check the changelog reads correctly, then merge it. |
| 9 | **Deploy** | GitHub Actions | Merging the version PR tags the version, publishes the image, and, once the owner has enabled it, upgrades production with no downtime ([ADR 0014](adr/0014-deploy-pipeline.md), [ADR 0015](adr/0015-zero-downtime-upgrades.md)). |
| 10 | **Verify** | Whoever cut the release | Run the lines of the [smoke checklist](plan/dev-guild-smoke-test.md) that the release touched, in the dev guild, and check `/staff actions` for failures. This is the end-to-end check; CI does not run commands. |

Rules that keep this safe to automate:

- One ticket, one PR, one release note, about 400 lines.
- An agent never merges its own PR and never touches production.
- A migration PR is never open at the same time as another migration PR.
- A release that changes the meaning of an existing route, or an action's input, must keep old and new valid together for the seconds two versions overlap.
- Rolling back is deploying the previous version. It works because migrations are expand-only.
