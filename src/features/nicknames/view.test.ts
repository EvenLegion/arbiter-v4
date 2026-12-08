import { expect, test } from "vitest";
import { syncFinished } from "./view.ts";

test("a sync with nothing to change names the accounts it skipped", () => {
  const counts = {
    change: 0,
    failed: 0,
    unchanged: 40,
    skipped_staff: 0,
    skipped_owner: 1,
    skipped_bot: 0,
    replaced: 1,
    missing: 0,
  };
  expect(syncFinished(counts)).toBe(
    "Nickname sync finished. Every nickname is already right (1 owner or bot skipped, 1 replaced). Nothing was changed.",
  );
});
