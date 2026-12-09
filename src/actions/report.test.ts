import { expect, test } from "vitest";
import { discordReason } from "../discord/replies.ts";
import { NOTHING_MORE } from "./errors.ts";
import {
  buildReport,
  CAUSES,
  failureMessage,
  GRANT_AND_RERUN,
  grantAndRetry,
  INLINE_PROBLEMS,
  MESSAGE_LIMIT,
  PROBLEMS_FILE,
  renderReport,
  toCsv,
  type Cause,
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

test("a report too long for one message shows whole lines, says how many more, and attaches the CSV", () => {
  const note = failureMessage({ kind: "transient" }).repeat(2);
  const long = Array.from({ length: INLINE_PROBLEMS }, (_, n) => ({
    key: String(100_000_000_000_000_000n + BigInt(n)),
    label: `<@${100_000_000_000_000_000n + BigInt(n)}>`,
    status: "WARNED" as const,
    note,
  }));
  const message = renderReport({
    headline: "Not finished.",
    lines: [],
    problems: long,
  });
  const lines = message.content?.split("\n") ?? [];
  const shown = lines.filter((line) => line.startsWith("- <@"));

  expect(message.content?.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
  expect(shown.every((line) => line.endsWith(note))).toBe(true);
  expect(lines.at(-1)).toBe(
    `…and ${INLINE_PROBLEMS - shown.length} more in ${PROBLEMS_FILE}.`,
  );
  expect(message.files?.[0]?.name).toBe(PROBLEMS_FILE);
});

test("a report rendered into less room still keeps whole lines and attaches the CSV", () => {
  const message = renderReport(report(18), 400);

  expect(message.content?.length).toBeLessThanOrEqual(400);
  expect(message.content?.split("\n").at(-1)).toMatch(/^…and \d+ more in /);
  expect(message.files?.[0]?.name).toBe(PROBLEMS_FILE);
});

test("CSV cells that a spreadsheet could run as formulas are escaped", () => {
  const cells = ["=SUM(A1)", "+1", "-2", "@cmd", "\tx", "\rx", "plain"];
  expect(toCsv([cells, [-3, null, 'a,"b"']]).split("\n")).toEqual([
    "'=SUM(A1),'+1,'-2,'@cmd,'\tx,\"'\rx\",plain",
    '-3,,"a,""b"""',
  ]);
});

const outcome = (
  status: "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED",
  cause?: Cause,
) =>
  renderReport(
    buildReport({
      status,
      headline: "Headline.",
      steps: {},
      cause,
      ref: "A-812",
    }),
  ).content?.split("\n");

const REFERENCE =
  "Reference A-812. Staff can see details with `/staff actions show action:812`.";

test("a reply opens with its outcome and closes with the reference unless it plainly succeeded or was refused", () => {
  expect(outcome("SUCCEEDED")).toEqual(["Headline."]);
  for (const cause of ["user", "setup"] as const) {
    expect(outcome("FAILED", cause)).toEqual([
      "Headline.",
      "Nothing was changed.",
    ]);
  }
  expect(outcome("PARTIAL")).toEqual(["**Partly done.** Headline.", REFERENCE]);
  const bare = buildReport({
    status: "PARTIAL",
    headline: undefined,
    steps: {},
  });
  expect(renderReport(bare).content).toBe("**Partly done.**");
  expect(outcome("CANCELLED", "cancelled")).toEqual([
    "**Cancelled.** Headline.",
    REFERENCE,
  ]);
  for (const cause of CAUSES.filter((c) => c !== "user" && c !== "setup")) {
    expect(outcome("FAILED", cause)).toEqual([
      "**Failed.** Headline.",
      "Nothing was changed.",
      REFERENCE,
    ]);
  }
});

const attention = (
  status: "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED",
  steps: Parameters<typeof buildReport>[0]["steps"] = {},
  cause?: Cause,
) => buildReport({ status, headline: "H.", steps, cause }).needsAttention;
const refused = (kind?: string) => ({
  dm: { status: "failed" as const, label: "DM", reason: "No.", kind },
});

test("only a failure, or a partly done action with an unexpected problem, needs attention", () => {
  expect(attention("SUCCEEDED")).toBe(false);
  expect(attention("CANCELLED", {}, "cancelled")).toBe(false);
  expect(attention("FAILED", {}, "user")).toBe(false);
  expect(attention("FAILED", {}, "setup")).toBe(false);
  expect(attention("FAILED", {}, "gave_up")).toBe(true);
  expect(attention("FAILED", {}, "bug")).toBe(true);
  expect(attention("PARTIAL", refused("cannot_dm"))).toBe(false);
  expect(attention("PARTIAL", refused("unknown_member"))).toBe(false);
  expect(attention("PARTIAL", refused("permission"))).toBe(true);
  expect(attention("PARTIAL", refused())).toBe(true);
  expect(attention("PARTIAL", { x: { status: "unknown", label: "X" } })).toBe(
    true,
  );
  const items = {
    total: 2,
    done: 1,
    failed: 1,
    warned: 0,
    skipped: 0,
    problems: [],
  };
  expect(
    attention("PARTIAL", { x: { status: "done", label: "X", items } }),
  ).toBe(true);
});

test("a report stored before outcomes were recorded renders as it did", () => {
  expect(renderReport({ headline: "Old.", lines: ["X: done."] }).content).toBe(
    "Old.\nX: done.",
  );
});

const failedStep = (kind: string, remedy?: string) => ({
  status: "failed" as const,
  label: "Badge role",
  reason: "No.",
  kind,
  ...(remedy === undefined ? {} : { remedy }),
});

test("a not done line ends with its remedy, or a default by the Discord error", () => {
  const { lines } = buildReport({
    status: "PARTIAL",
    headline: "H.",
    steps: {
      badge: failedStep(
        "permission",
        "Move my role, then run `/staff rank sync`.",
      ),
      role: failedStep("permission"),
      dm: failedStep("cannot_dm"),
      other: failedStep("unavailable"),
    },
  });
  expect(lines).toEqual([
    "Badge role: not done. No. Move my role, then run `/staff rank sync`.",
    `Badge role: not done. No. ${GRANT_AND_RERUN}`,
    `Badge role: not done. No. ${NOTHING_MORE}`,
    "Badge role: not done. No.",
  ]);
  const failed = (cause: Cause) =>
    buildReport({
      status: "FAILED",
      headline: "H.",
      ref: "A-7",
      cause,
      steps: { role: failedStep("permission") },
    }).lines;
  expect(failed("permission")[0]).toBe(
    `Badge role: not done. No. ${grantAndRetry("A-7")}`,
  );
  expect(grantAndRetry("A-7")).toContain("`/staff actions retry action:7`");
  expect(failed("user")[0]).toBe(
    `Badge role: not done. No. ${GRANT_AND_RERUN}`,
  );
  const left = buildReport({
    status: "PARTIAL",
    headline: "H.",
    steps: { badge: failedStep("unknown_member", "Run a sync.") },
  });
  expect(left.lines).toEqual([`Badge role: not done. No. ${NOTHING_MORE}`]);
  const dms = buildReport({
    status: "PARTIAL",
    headline: "H.",
    steps: {
      dms: {
        status: "done",
        label: "DMs",
        remedy: "Ask them again.",
        items: {
          total: 2,
          done: 1,
          warned: 0,
          failed: 1,
          skipped: 0,
          problems: [
            {
              key: "1",
              label: "<@1>",
              status: "FAILED",
              note: discordReason("cannot_dm"),
            },
          ],
        },
      },
    },
  });
  expect(dms.lines.slice(0, 2)).toEqual([
    "DMs: 1 of 2 done, 1 failed.",
    NOTHING_MORE,
  ]);
  const stopped = buildReport({
    status: "PARTIAL",
    headline: "H.",
    steps: {
      dms: {
        status: "failed",
        label: "DMs",
        reason: "Stopped.",
        kind: "cannot_dm",
        remedy: "Ask them again.",
        items: {
          total: 9,
          done: 0,
          warned: 0,
          failed: 1,
          skipped: 8,
          problems: [
            {
              key: "1",
              label: "<@1>",
              status: "FAILED",
              note: discordReason("cannot_dm"),
            },
          ],
        },
      },
    },
  });
  expect(stopped.lines).toContain("Ask them again.");
  expect(stopped.lines).not.toContain(NOTHING_MORE);
});
