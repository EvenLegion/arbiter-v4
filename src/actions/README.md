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
