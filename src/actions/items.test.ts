import { expect, test } from "vitest";
import type { ItemStatus } from "./item-store.ts";
import { firstFailures, IDENTICAL_FAILURES } from "./item-summary.ts";

type Outcome = readonly [ItemStatus, string | null];

const run = (alreadyDone: boolean, outcomes: readonly Outcome[]) => {
  const record = firstFailures(alreadyDone);
  return outcomes.map(([status, note]) => record(status, note));
};

const denied: Outcome[] = Array.from({ length: IDENTICAL_FAILURES }, () => [
  "FAILED",
  "Missing Permissions",
]);

test("five identical permanent failures stop the run", () => {
  expect(run(false, denied)).toEqual([
    ...Array.from({ length: IDENTICAL_FAILURES - 1 }, () => undefined),
    "Missing Permissions",
  ]);
});

test("a warned item neither counts toward nor breaks the stop", () => {
  const warned: Outcome = ["WARNED", "That member is no longer in the server."];
  expect(run(false, [warned, ...denied]).at(-1)).toBe("Missing Permissions");
});

test.each<[string, boolean, readonly Outcome[]]>([
  ["a success comes first", false, [["DONE", null], ...denied]],
  ["the reasons differ", false, [["FAILED", "Unknown Member"], ...denied]],
  ["an earlier run finished an item", true, denied],
])("the run goes on when %s", (_, alreadyDone, outcomes) => {
  expect(run(alreadyDone, outcomes)).not.toContain("Missing Permissions");
});
