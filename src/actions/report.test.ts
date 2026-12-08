import { expect, test } from "vitest";
import {
  buildReport,
  INLINE_PROBLEMS,
  PROBLEMS_FILE,
  renderReport,
  type ItemProblem,
} from "./report.ts";

const problems = (count: number): ItemProblem[] =>
  Array.from({ length: count }, (_, n) => ({
    key: String(n + 1),
    label: `<@${n + 1}>`,
    status: "FAILED",
    note: n === 0 ? 'Said "no", twice' : "Missing Permissions",
  }));

const report = (count: number) => ({
  headline: "Done.",
  lines: ["Roles: 75 of 100 done, 25 failed."],
  problems: problems(count),
});

test("the report shows the first 20 failures inline and attaches every failure as CSV beyond that", () => {
  const message = renderReport(report(25));
  const lines = message.content?.split("\n") ?? [];

  expect(lines.filter((line) => line.startsWith("- <@"))).toHaveLength(
    INLINE_PROBLEMS,
  );
  expect(lines.at(-1)).toBe(`…and 5 more in ${PROBLEMS_FILE}.`);
  const [file] = message.files ?? [];
  const rows = file?.content.split("\n") ?? [];
  expect(file?.name).toBe(PROBLEMS_FILE);
  expect(rows).toHaveLength(26);
  expect(rows[0]).toBe("key,label,status,note");
  expect(rows[1]).toBe('1,<@1>,FAILED,"Said ""no"", twice"');
});

test("twenty failures or fewer need no CSV", () => {
  expect(renderReport(report(INLINE_PROBLEMS)).files).toBeUndefined();
});

const failedFanOut = (done: number, warned: number) => ({
  roles: {
    status: "failed" as const,
    label: "Roles",
    reason: "Discord kept rate-limiting this action.",
    items: {
      total: 3,
      done,
      warned,
      failed: 0,
      skipped: 3 - done - warned,
      problems: [],
    },
  },
});

const nothing = (done: number, warned: number) =>
  buildReport({
    status: "FAILED",
    headline: undefined,
    steps: failedFanOut(done, warned),
  }).lines.includes("Nothing was changed.");

test("a failed fan-out says nothing was changed only when no item was done or may have been", () => {
  expect(nothing(0, 0)).toBe(true);
  expect(nothing(1, 0)).toBe(false);
  expect(nothing(0, 1)).toBe(false);
});
