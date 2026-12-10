# Actions: notes beside the code

## `reconcile.ts`

`settle` is the one round loop for reconciling members: each round reads the
truth for the members still pending, applies the difference, and returns the
ones it still had to change. After `SETTLE_ROUNDS` it throws a transient
`DiscordError` with the caller's words, which staff see as the action's last
error. Badge roles, nicknames and the medal role settle through it.

Three loops look alike but stay out on purpose:

- `settleDivisions` (`features/members/actions.ts`) stores a member-read step
  and a separate divisions commit for each member snapshot it handles
  (`member:2`, `divisions:2`), and caps only the rounds that wrote. Retry reads
  those stored step names.
- `syncMemberships` (`features/divisions/sync.ts`) runs up to 4 rounds,
  each a commit, returns as soon as a round changes nothing, and reports
  `settled: false` instead of throwing.
- `settleMessages` (`features/events/messages.ts`) settles a whole view, not a
  list of members, and gathers every failure before throwing the worst.

`applyAndConfirm` is the bulk shape that follows a feature's plan step: apply
the change to each member as a fan-out, drop the members that failed or
warned (and any the feature skips, such as members who left), then confirm the
rest by settling them again. Rank sync, finalize, event medals, nickname sync
and dev sync use it. The plan step stays in each feature, since its result
differs per feature.

Its `confirm.stored` says how the confirm is stored, not how it behaves:
`"fan-out"` confirms in batches of 20 as a fan-out, `"step"` confirms everyone
as one step. Nickname sync and dev sync store their confirm as one step, the
others as a fan-out, and retry reads the stored record as it was written, so
the two cannot be merged without breaking the retry of an action recorded by
the other version. The confirm runs only when at least one member remains after
that filtering (D680). It returns the members it confirmed only for the fan-out form,
which confirms batch by batch; the step form reports none.
