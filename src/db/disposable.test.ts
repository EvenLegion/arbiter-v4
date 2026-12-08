import { expect, test } from "vitest";
import {
  devDatabaseName,
  isDevDatabase,
  isDisposable,
  refuseUnlessDisposable,
  shouldSweep,
  SWEEP_AGE_MS,
  testDatabaseName,
} from "./disposable.ts";

const now = new Date("2026-12-08T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

test("the sweep keeps a recent test database and drops one past the sweep age", () => {
  const recent = testDatabaseName("clone", ago(60_000), "1a2b3c4d");
  const stale = testDatabaseName(
    "template",
    ago(SWEEP_AGE_MS + 1_000),
    "0123456789ab_1a2b3c4d",
  );
  expect(shouldSweep(recent, now)).toBe(false);
  expect(shouldSweep(stale, now)).toBe(true);
});

test.each([
  "arbiter",
  "postgres",
  "arbiter_dev_main",
  "arbiter_production",
  "arbiter_test_",
  "arbiter_test_main",
  "arbiter_test_main_c1a2b3c4",
  "arbiter_test_aaaaaa_c1a2b3c4d_extra",
])("the sweep keeps %s, which it cannot prove is a test database", (name) => {
  expect(shouldSweep(name, now)).toBe(false);
});

test("db:setup touches only dev databases", () => {
  expect(isDevDatabase("arbiter_dev_av4_02")).toBe(true);
  expect(isDevDatabase(testDatabaseName("clone", now, "1a2b3c4d"))).toBe(false);
  expect(isDevDatabase("arbiter")).toBe(false);
});

test("only dev and test databases may be dropped", () => {
  expect(isDisposable("arbiter_dev_av4_02")).toBe(true);
  expect(isDisposable(testDatabaseName("clone", now, "1a2b3c4d"))).toBe(true);
  expect(isDisposable("arbiter")).toBe(false);
  expect(isDisposable("postgres")).toBe(false);
});

test.each([
  "arbiter",
  "postgres",
  "arbiter_production",
  "dev_arbiter",
  "test_arbiter_dev",
])("the seed and reset guard refuses %s", (name) => {
  expect(() => refuseUnlessDisposable(name, "seed")).toThrow(
    `Refusing to seed ${name}`,
  );
});

test.each(["arbiter_dev", "arbiter_dev_av4_04", "arbiter_test_tmp_c1a2b3c4"])(
  "the seed and reset guard allows %s",
  (name) => {
    expect(() => refuseUnlessDisposable(name, "seed")).not.toThrow();
  },
);

test("two checkouts on a detached HEAD get two dev databases, each a dev name within 63 characters", () => {
  const first = devDatabaseName("HEAD", "/work/one");
  const second = devDatabaseName("HEAD", "/work/two");
  expect(first).not.toBe(second);
  expect(devDatabaseName("feature/a-b", "/work/one")).not.toBe(
    devDatabaseName("feature/a_b", "/work/two"),
  );
  const long = devDatabaseName("x".repeat(100), "/work/one");
  expect(long.length).toBeLessThanOrEqual(63);
  expect(isDevDatabase(long)).toBe(true);
});
