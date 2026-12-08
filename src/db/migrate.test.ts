import { expect, test } from "vitest";
import { type Migration, plan } from "./migrate.ts";

const migration = (tag: string, hash = `hash-${tag}`): Migration => ({
  tag,
  sql: "",
  hash,
});

const local = [migration("0000_a"), migration("0001_b"), migration("0002_c")];

test("pending migrations are the ones after the recorded history", () => {
  expect(plan(local, local.slice(0, 1))).toEqual({
    pending: local.slice(1),
    ahead: [],
  });
  expect(plan(local, local)).toEqual({ pending: [], ahead: [] });
});

test("a database ahead of the code applies nothing and reports what it has beyond", () => {
  expect(plan(local.slice(0, 2), local)).toEqual({
    pending: [],
    ahead: ["0002_c"],
  });
});

test("an edited migration stops the runner, naming it", () => {
  expect(() =>
    plan(local, [migration("0000_a"), migration("0001_b", "other")]),
  ).toThrow("Migration 0001_b was edited after it was applied");
});

test("a different migration at the same position stops the runner, naming both", () => {
  expect(() => plan(local, [migration("0000_a"), migration("0001_x")])).toThrow(
    "The database has migration 0001_x where this code has 0001_b",
  );
});
