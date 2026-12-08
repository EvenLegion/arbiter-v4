import { expect, test } from "vitest";
import { settableClock } from "../clock.ts";
import { DiscordError } from "../discord/port.ts";
import { FakeDiscord } from "../discord/fake.ts";
import { createLog } from "../log.ts";
import { TEST_START } from "../testing/app.ts";
import {
  deliverReport,
  PROGRESS_MS,
  progressReporter,
  reportTargets,
  REQUEUE_REPLY_MS,
} from "./delivery.ts";

const log = createLog("silent");

const row = (expiresInMs: number) => ({
  id: 7,
  source: "command" as const,
  actorDiscordUserId: "42",
  replyToken: "token",
  replyExpiresAt: new Date(TEST_START.getTime() + expiresInMs),
  retries: 0,
});

const counts = { total: 100, done: 10, failed: 0, warned: 0, skipped: 0 };

test("progress is sent only when it changed", async () => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const { report } = progressReporter({
    discord,
    clock,
    log,
    row: row(900_000),
    bulk: true,
  });

  await report(counts);
  clock.advance(PROGRESS_MS);
  await report(counts);
  clock.advance(PROGRESS_MS);
  await report({ ...counts, done: 20 });

  expect(discord.calls.map((call) => call.args[1])).toEqual([
    { content: "Working on it: 10 of 100 handled. (A-7)" },
    { content: "Working on it: 20 of 100 handled. (A-7)" },
  ]);
});

test.each([
  ["the token has expired", -1, false],
  ["the reply edit fails", 900_000, true],
])("the report falls back to a DM when %s", async (_, expiresInMs, fails) => {
  const discord = new FakeDiscord();
  if (fails) discord.failNext("editReply", new DiscordError("token_expired"));
  const target = row(expiresInMs);
  const targets = reportTargets(target, "SUCCEEDED", TEST_START);
  const via = await deliverReport({ discord, log }, target, targets, {
    content: "Done.",
  });

  expect(via).toBe("dm");
  expect(discord.calls).toEqual([
    {
      method: "sendDm",
      args: ["42", { content: "Done." }, { nonce: "A-7:report" }],
    },
  ]);
});

test("a retried action reports only by DM, with a nonce of its own", async () => {
  const discord = new FakeDiscord();
  const target = { ...row(900_000), source: "button" as const, retries: 1 };
  const targets = reportTargets(target, "SUCCEEDED", TEST_START);
  expect(targets).toEqual(["dm"]);
  await deliverReport({ discord, log }, target, targets, { content: "Done." });
  expect(discord.calls).toEqual([
    {
      method: "sendDm",
      args: ["42", { content: "Done." }, { nonce: "A-7:report:1" }],
    },
  ]);
});

test("a bulk action from a button shows progress in one ephemeral follow-up and ends it with the report", async () => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const target = { ...row(900_000), source: "button" as const };
  const reporter = progressReporter({
    discord,
    clock,
    log,
    row: target,
    bulk: true,
  });

  await reporter.report(counts);
  clock.advance(PROGRESS_MS);
  await reporter.report({ ...counts, done: 20 });
  const id = reporter.followUpId();
  const targets = reportTargets(target, "SUCCEEDED", clock.now(), true);
  const via = await deliverReport(
    { discord, log },
    target,
    targets,
    {
      content: "Done.",
    },
    id,
  );

  expect(targets).toEqual(["followUp", "dm"]);
  expect(reportTargets(target, "SUCCEEDED", clock.now(), false)).toEqual([]);
  expect(via).toBe("followUp");
  expect(discord.calls).toEqual([
    {
      method: "followUp",
      args: [
        "token",
        { content: "Working on it: 10 of 100 handled. (A-7)" },
        { ephemeral: true },
      ],
    },
    {
      method: "editFollowUp",
      args: [
        "token",
        id,
        { content: "Working on it: 20 of 100 handled. (A-7)" },
      ],
    },
    { method: "editFollowUp", args: ["token", id, { content: "Done." }] },
  ]);
});

const steps = {
  draft: { status: "done", label: "Draft" },
  thread: { status: "done", label: "Thread" },
  rename: { status: "started", label: "Channel rename" },
} as const;

const finished = [
  "Not finished yet. Done so far:",
  "- Draft: done.",
  "- Thread: done.",
];

const requeueAfter = async (options: {
  readonly delayMs: number;
  readonly source?: "command" | "button";
  readonly expiresInMs?: number;
  readonly progress?: boolean;
  readonly bulk?: boolean;
}) => {
  const discord = new FakeDiscord();
  const clock = settableClock(TEST_START);
  const reporter = progressReporter({
    discord,
    clock,
    log,
    row: {
      ...row(options.expiresInMs ?? 900_000),
      source: options.source ?? "command",
    },
    bulk: options.bulk ?? true,
  });
  if (options.progress === true) await reporter.report(counts);
  const runAt = new Date(TEST_START.getTime() + options.delayMs);
  await reporter.requeued(steps, runAt, options.delayMs);
  const at = `<t:${Math.ceil(runAt.getTime() / 1000)}:R>`;
  const last = discord.calls.at(-1)?.args[1];
  return { calls: discord.calls.length, last, at };
};

test("a requeue longer than the threshold edits the reply with the finished steps; one at the threshold sends nothing", async () => {
  const long = await requeueAfter({ delayMs: REQUEUE_REPLY_MS + 1 });
  const short = await requeueAfter({ delayMs: REQUEUE_REPLY_MS });

  expect(long.last).toEqual({
    content: [
      ...finished,
      `The rest will run ${long.at}, and this reply will show the report. (A-7)`,
    ].join("\n"),
  });
  expect(short.calls).toBe(0);
});

test("the interim text says where the report will arrive", async () => {
  const delayMs = 60_000;
  const button = await requeueAfter({ delayMs, source: "button" });
  const expiring = await requeueAfter({ delayMs, expiresInMs: 100_000 });
  const progress = await requeueAfter({ delayMs, progress: true });

  expect(button.last).toEqual({
    content: [
      ...finished,
      `The rest will run ${button.at}, and this message will show the result. (A-7)`,
    ].join("\n"),
  });
  expect(expiring.last).toEqual({
    content: [
      ...finished,
      `The rest will run ${expiring.at}. This reply expires before then, so the report will arrive by DM and in \`/staff actions show action:7\`.`,
    ].join("\n"),
  });
  expect(progress.calls).toBe(2);
  expect(progress.last).toEqual({
    content: [
      "Working on it: 10 of 100 handled.",
      ...finished,
      `The rest will run ${progress.at}, and this reply will show the report. (A-7)`,
    ].join("\n"),
  });
});

test("a simple button waiting over 5 s gets one private note; a wait of 5 s gets none", async () => {
  const long = await requeueAfter({
    delayMs: 30_000,
    source: "button",
    bulk: false,
  });
  const short = await requeueAfter({
    delayMs: REQUEUE_REPLY_MS,
    source: "button",
    bulk: false,
  });
  expect(long.calls).toBe(1);
  expect(short.calls).toBe(0);
});
