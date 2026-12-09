import { expect, test } from "vitest";
import { keptSteps, retryRefusal, type Retryable } from "./retry.ts";

const report = { headline: "", lines: [], cause: "bug" };

const failed: Retryable = {
  kind: "known",
  status: "FAILED",
  report,
  steps: { save: { status: "done", label: "Saved" } },
};

const knows = (kind: string) => kind === "known";

test("only a failed action that was not refused and did not stop at an unknown delivery can be retried", () => {
  expect(retryRefusal(failed, knows)).toBeUndefined();
  expect(retryRefusal({ ...failed, status: "PARTIAL" }, knows)).toEqual({
    reason: "not_failed",
    status: "PARTIAL",
  });
  expect(retryRefusal({ ...failed, report: null }, knows)).toEqual({
    reason: "no_cause",
  });
  expect(
    retryRefusal({ ...failed, report: { ...report, cause: "user" } }, knows),
  ).toEqual({ reason: "refused" });
  for (const last of [
    { status: "started", label: "Ping" },
    { status: "unknown", label: "Ping" },
  ]) {
    expect(
      retryRefusal(
        {
          ...failed,
          steps: { save: { status: "done", label: "Saved" }, ping: last },
        },
        knows,
      ),
    ).toEqual({ reason: "unknown_delivery", label: "Ping" });
  }
  const after = { status: "done", label: "Summary" };
  const ping = { status: "unknown", label: "Ping" };
  expect(
    retryRefusal({ ...failed, steps: { ping, summary: after } }, knows),
  ).toEqual({ reason: "unknown_delivery", label: "Ping" });
  expect(
    retryRefusal(
      { ...failed, steps: { dm: { ...ping, optional: true }, summary: after } },
      knows,
    ),
  ).toBeUndefined();
  for (const cause of ["gave_up", "setup"] as const) {
    expect(
      retryRefusal({ ...failed, report: { ...report, cause } }, knows),
    ).toEqual({ reason: "refused" });
  }
  expect(
    retryRefusal({ ...failed, steps: { a: { status: "done" } } }, knows),
  ).toEqual({ reason: "unreadable" });
  expect(retryRefusal({ ...failed, kind: "newer" }, knows)).toEqual({
    reason: "unknown_kind",
    kind: "newer",
  });
});

test("a retry keeps finished steps and once steps, and clears failed and unknown retry or commit steps", () => {
  const kept = keptSteps({
    a: { status: "done", label: "A" },
    b: { status: "started", label: "B" },
    c: { status: "unknown", label: "C" },
    d: { status: "unknown", label: "D", effect: "retry" },
    e: { status: "unknown", label: "E", effect: "commit" },
    f: { status: "failed", label: "F", reason: "No." },
  });
  expect(Object.keys(kept)).toEqual(["a", "b", "c"]);
});
