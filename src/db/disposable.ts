import { createHash } from "node:crypto";

export const DEV_PREFIX = "arbiter_dev";
export const TEST_PREFIX = "arbiter_test_";
export const SWEEP_AGE_MS = 24 * 60 * 60 * 1000;

export type TestDatabaseKind = "build" | "template" | "clone";

const KIND_LETTER: Record<TestDatabaseKind, string> = {
  build: "b",
  template: "t",
  clone: "c",
};

const STAMPED = new RegExp(
  `^${TEST_PREFIX}([0-9a-z]{6,7})_(?:[bc][0-9a-f]{8}|t[0-9a-f]{12}_[0-9a-f]{8})$`,
);

export function isDevDatabase(name: string): boolean {
  return name.startsWith(DEV_PREFIX);
}

export function isDisposable(name: string): boolean {
  return isDevDatabase(name) || name.startsWith(TEST_PREFIX);
}

export function refuseUnlessDisposable(name: string, doing: string): void {
  if (!isDisposable(name)) {
    throw new Error(
      `Refusing to ${doing} ${name}: only databases named ${DEV_PREFIX}* or ${TEST_PREFIX}* are seeded, reset or dropped.`,
    );
  }
}

export function testDatabaseName(
  kind: TestDatabaseKind,
  now: Date,
  tag: string,
): string {
  const stamp = Math.floor(now.getTime() / 1000).toString(36);
  return `${TEST_PREFIX}${stamp}_${KIND_LETTER[kind]}${tag}`;
}

export function createdAt(name: string): Date | undefined {
  const stamp = STAMPED.exec(name)?.[1];
  return stamp === undefined
    ? undefined
    : new Date(Number.parseInt(stamp, 36) * 1000);
}

export function shouldSweep(name: string, now: Date): boolean {
  const created = createdAt(name);
  if (created === undefined) return false;
  return now.getTime() - created.getTime() > SWEEP_AGE_MS;
}

export function devDatabaseName(branch: string, checkout: string): string {
  const slug = branch
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
  const hash = createHash("sha256").update(checkout).digest("hex").slice(0, 8);
  const base = `${DEV_PREFIX}_${slug || "default"}`.slice(0, 63 - 9);
  return `${base}_${hash}`;
}
