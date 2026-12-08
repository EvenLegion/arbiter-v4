import type { Blocker } from "./store.ts";

const TEXT: Readonly<Record<Exclude<Blocker["kind"], "in_event">, string>> = {
  same_user: "The old and new accounts are the same account.",
  old_missing:
    "The old account has no record in Arbiter, so there is no history to move.",
  new_missing: "The new account has no record in Arbiter yet.",
  old_merged_elsewhere:
    "The old account was already replaced by a different account.",
  new_merged:
    "The new account was itself replaced by another account; choose the account the member uses now.",
};

export function blockerText(blocker: Blocker): string {
  if (blocker.kind === "in_event") {
    return `The ${blocker.account} account has attendance in an event that is active or in review; finalize or cancel that event first.`;
  }
  return TEXT[blocker.kind];
}
