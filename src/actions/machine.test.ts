import { expect, test } from "vitest";
import { actionStatus } from "../db/schema/index.ts";
import { canTransition, type Origin } from "./machine.ts";

const ALLOWED = new Set([
  "new>RUNNING",
  "new>QUEUED",
  "QUEUED>RUNNING",
  "RUNNING>SUCCEEDED",
  "RUNNING>PARTIAL",
  "RUNNING>FAILED",
  "RUNNING>QUEUED",
  "QUEUED>CANCELLED",
  "RUNNING>CANCELLED",
  "FAILED>QUEUED",
]);

test("only the transitions in ADR 0001's table are allowed", () => {
  const origins: Origin[] = ["new", ...actionStatus.enumValues];
  const allowed = origins.flatMap((from) =>
    actionStatus.enumValues
      .filter((to) => canTransition(from, to))
      .map((to) => `${from}>${to}`),
  );
  expect(new Set(allowed)).toEqual(ALLOWED);
});
