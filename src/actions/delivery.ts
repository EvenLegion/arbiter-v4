import type { Clock } from "../clock.ts";
import type { Discord, Message } from "../discord/port.ts";
import type { Log } from "../log.ts";
import type { Progress } from "./item-summary.ts";
import type { ActionStatus } from "./machine.ts";
import type { Steps } from "./steps.ts";
import type { ActionRow } from "./store.ts";

export type Via = "reply" | "followUp" | "dm";

export const PROGRESS_MS = 15_000;

export const EXPIRY_NOTICE_MS = 60_000;

export const REQUEUE_REPLY_MS = 5_000;

export const QUEUED_NOTICE_MS = 5_000;

export const queuedText = (ref: string, holder: number | null) =>
  holder === null
    ? `Queued. It starts as soon as a slot is free. (${ref})`
    : `Queued behind another bulk run (A-${holder}). It starts when that one ends. (${ref})`;

export interface Notes {
  get(id: number): string | undefined;
  set(id: number, messageId: string): void;
}

type Delivered = Pick<
  ActionRow,
  | "id"
  | "source"
  | "actorDiscordUserId"
  | "replyToken"
  | "replyExpiresAt"
  | "retries"
>;

const live = (row: Delivered, now: Date) =>
  row.replyToken !== null &&
  row.replyExpiresAt !== null &&
  row.replyExpiresAt > now;

export function reportTargets(
  row: Delivered,
  status: ActionStatus,
  now: Date,
  reportsSuccess = false,
): Via[] {
  if (row.actorDiscordUserId === null) return [];
  if (row.source === "event" || row.source === "system") return [];
  if (row.retries > 0) return ["dm"];
  if (row.source === "button" && status === "SUCCEEDED" && !reportsSuccess) {
    return [];
  }
  const first = row.source === "button" ? "followUp" : "reply";
  return live(row, now) ? [first, "dm"] : ["dm"];
}

export async function deliverReport(
  options: { readonly discord: Discord; readonly log: Log },
  row: Delivered,
  targets: readonly Via[],
  message: Message,
  followUpId?: string,
): Promise<Via | null> {
  const ref = `A-${row.id}`;
  for (const via of targets) {
    try {
      const { discord } = options;
      const token = row.replyToken ?? "";
      if (via === "reply") await discord.editReply(token, message);
      if (via === "followUp" && followUpId !== undefined) {
        await discord.editFollowUp(token, followUpId, message);
      } else if (via === "followUp") {
        await discord.followUp(token, message, { ephemeral: true });
      }
      if (via === "dm") {
        const nonce =
          row.retries === 0 ? `${ref}:report` : `${ref}:report:${row.retries}`;
        await discord.sendDm(row.actorDiscordUserId ?? "", message, { nonce });
      }
      return via;
    } catch (error) {
      options.log.warn({ err: error, ref, via }, "Report not delivered");
    }
  }
  return null;
}

export const progressText = (progress: Progress, ref: string) => {
  const { done, failed, warned, skipped, total } = progress;
  const handled = done + failed + warned + skipped;
  const problems = failed > 0 ? `, ${failed} failed` : "";
  return `Working on it: ${handled} of ${total} handled${problems}. (${ref})`;
};

export const expiryText = (ref: string, state = "Still working.") =>
  `${state} This reply expires soon, so the report will arrive by DM and in \`/staff actions show action:${ref.slice(2)}\`.`;

export function requeueText(options: {
  readonly steps: Steps;
  readonly runAt: Date;
  readonly ref: string;
  readonly expires: boolean;
  readonly button: boolean;
  readonly progress?: string | undefined;
}): string {
  const { steps, runAt, ref } = options;
  const done = Object.values(steps).filter((step) => step.status === "done");
  const lines = done.map((step) => `- ${step.label}: done.`);
  const when = `<t:${Math.ceil(runAt.getTime() / 1000)}:R>`;
  const show = `\`/staff actions show action:${ref.slice(2)}\``;
  const rest = options.expires
    ? `The rest will run ${when}. This ${options.button ? "message" : "reply"} expires before then, so the report will arrive by DM and in ${show}.`
    : options.button
      ? `The rest will run ${when}, and this message will show the result. (${ref})`
      : `The rest will run ${when}, and this reply will show the report. (${ref})`;
  const head = done.length > 0 ? ["Not finished yet. Done so far:"] : [];
  const progress =
    options.progress === undefined
      ? []
      : [options.progress.replace(` (${ref})`, "")];
  return [...progress, ...head, ...lines, rest].join("\n");
}

export interface ProgressReporter {
  readonly report: (progress: Progress) => Promise<void>;
  readonly requeued: (
    steps: Steps,
    runAt: Date,
    delayMs: number,
  ) => Promise<void>;
  readonly followUpId: () => string | undefined;
}

export function progressReporter(options: {
  readonly discord: Discord;
  readonly clock: Clock;
  readonly log: Log;
  readonly row: Delivered;
  readonly bulk: boolean;
  readonly notes?: Notes;
}): ProgressReporter {
  const { discord, clock, log, row } = options;
  const ref = `A-${row.id}`;
  const token = row.replyToken ?? "";
  const button = row.source === "button";
  let last: string | undefined;
  let lastAt = Number.NEGATIVE_INFINITY;
  let followUpId = options.notes?.get(row.id);
  let usable = row.retries === 0;
  const open =
    row.source === "command" ||
    row.source === "modal" ||
    (button && options.bulk);
  const send = async (content: string) => {
    if (!button) return discord.editReply(token, { content });
    if (followUpId !== undefined) {
      return discord.editFollowUp(token, followUpId, { content });
    }
    const sent = await discord.followUp(
      token,
      { content },
      { ephemeral: true },
    );
    followUpId = sent.messageId;
    options.notes?.set(row.id, sent.messageId);
  };
  const edit = async (content: string) => {
    try {
      await send(content);
    } catch (error) {
      usable = false;
      log.warn({ err: error, ref }, "Progress not shown; reply unavailable");
    }
  };
  const report = async (progress: Progress) => {
    const now = clock.now();
    if (!open || !usable || !live(row, now)) return;
    const expiresAt = row.replyExpiresAt?.getTime() ?? 0;
    if (now.getTime() >= expiresAt - EXPIRY_NOTICE_MS) {
      usable = false;
      return edit(expiryText(ref));
    }
    const text = progressText(progress, ref);
    if (text === last || now.getTime() - lastAt < PROGRESS_MS) return;
    last = text;
    lastAt = now.getTime();
    return edit(text);
  };
  const requeued = async (steps: Steps, runAt: Date, delayMs: number) => {
    if (!(open || button) || !usable || !live(row, clock.now())) return;
    if (delayMs <= REQUEUE_REPLY_MS) return;
    const expiresAt = row.replyExpiresAt?.getTime() ?? 0;
    const expires = runAt.getTime() >= expiresAt - EXPIRY_NOTICE_MS;
    if (expires) usable = false;
    const text = { steps, runAt, ref, expires, button, progress: last };
    return edit(requeueText(text));
  };
  return { report, requeued, followUpId: () => followUpId };
}
