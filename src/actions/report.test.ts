import { expect, test } from "vitest";
import {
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
