# 0012: Codex reviews every PR; Claude reviews on request

Status: accepted 2026-12-08. The owner (Spacesai1or) has added this repository to the Codex and Claude GitHub apps. CodeRabbit is not used.

## Context

The owner wants review to start automatically when a PR opens. Two automated reviewers are available. Codex reads review instructions from the "Review guidelines" section of `AGENTS.md`. Claude Code Review reads `REVIEW.md` and `CLAUDE.md` from the default branch; it is billed by tokens per review, and its default setting reviews again after every push.

## Decision

### One set of rules

The "Review guidelines" section of [AGENTS.md](../../AGENTS.md) is the only place review rules live. [REVIEW.md](../../REVIEW.md) is a pointer: it includes `AGENTS.md` and maps its priorities onto Claude's severities (P0 and P1 are reported as Important and labelled; nits are not reported). Both reviewers therefore apply the same list. A change to the rules takes effect for Claude once it is on `main`.

### Who reviews what

| Reviewer | When | How it starts |
| -------- | ---- | ------------- |
| **Codex** | Every PR, and again after each push that answers a finding | Automatically when the PR opens. Afterwards the PR's author comments `@codex review` on the PR. |
| **Claude** | On request | A top-level PR comment containing only `@claude review`. It reviews the current head once and does not follow later pushes. |
| **Architecture review** | Architecture-sensitive PRs | A maintainer reviews the PR's design, or asks someone to. |

Claude runs on request, not on every PR, because Codex already gates every PR, a second bot on each 400-line PR doubles the findings to answer, and each run is paid for. A maintainer requests it in two cases:

- **Before an architecture review**, so mechanical findings are fixed before the more expensive read.
- **When the author and Codex disagree** about a finding and a second reading would settle it.

Claude's findings are fixed or answered like Codex's. The merge rule does not wait for a Claude review nobody requested.

For this to hold, the repository's trigger in Claude's organisation settings must be **Manual**. The default for a newly added repository is "After every push".

### Architecture-sensitive

A PR is architecture-sensitive, and gets the label `architecture`, when it:

- changes `src/actions/`, `src/discord/` outside `live/`, `src/db/migrate.ts`, the attendance tracker, `deploy/` or `.github/workflows/`;
- adds a migration;
- changes an ADR or the "Review guidelines".

Architecture-sensitive tickets in the v4 build: AV4-02, 03, 04, 06, 07, 10, 31, 42, 60, 81 and 82.

### Merge rule

A maintainer merges when all of these hold for the PR's latest commit:

1. CI is green.
2. Codex has reviewed that commit and reports no major issues. "Didn't find any major issues" counts. A P0 or P1 finding is fixed, or answered with a reason the maintainer accepts and then resolved; a fix is a new commit, so Codex reviews again.
3. If the PR is architecture-sensitive, the architecture review has no open finding.

Branch protection on `main`: PRs only, squash merge, required check `check`.

### Addressing feedback

The author of the PR follows it on GitHub, fixes or answers each finding, and asks Codex for a re-review after pushing ([workflow](../workflow.md)). A finding is answered, never silently dismissed.

## Consequences

- Review rules are versioned with the code and change by PR.
- Review quality depends on keeping the guidelines short and specific; update them when a new class of mistake gets through.
- To have Claude review every PR later, change the repository's trigger to "Once after PR creation". Nothing in the repository changes.
