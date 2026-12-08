import type { Clock } from "../clock.ts";
import type { Discord, Message } from "../discord/port.ts";
import type { Log } from "../log.ts";
import type { Progress } from "./item-summary.ts";
import type { ActionStatus } from "./machine.ts";
import type { ActionRow } from "./store.ts";

export type Via = "reply" | "followUp" | "dm";

export const PROGRESS_MS = 15_000;

export const EXPIRY_NOTICE_MS = 60_000;

type Delivered = Pick<
  ActionRow,
  "id" | "source" | "actorDiscordUserId" | "replyToken" | "replyExpiresAt"
>;

const live = (row: Delivered, now: Date) =>
  row.replyToken !== null &&
  row.replyExpiresAt !== null &&
  row.replyExpiresAt > now;

export function reportTargets(
  row: Delivered,
  status: ActionStatus,
  now: Date,
): Via[] {
  if (row.actorDiscordUserId === null) return [];
  if (row.source === "event" || row.source === "system") return [];
  if (row.source === "button" && status === "SUCCEEDED") return [];
  const first = row.source === "button" ? "followUp" : "reply";
  return live(row, now) ? [first, "dm"] : ["dm"];
}

export async function deliverReport(
  options: { readonly discord: Discord; readonly log: Log },
  row: Delivered,
  targets: readonly Via[],
  message: Message,
): Promise<Via | null> {
  const ref = `A-${row.id}`;
  for (const via of targets) {
    try {
      const { discord } = options;
      const token = row.replyToken ?? "";
      if (via === "reply") await discord.editReply(token, message);
      if (via === "followUp") {
        await discord.followUp(token, message, { ephemeral: true });
      }
      if (via === "dm") {
        const nonce = `${ref}:report`;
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

export const expiryText = (ref: string) =>
  `Still working. This reply expires soon, so the report will arrive by DM and in \`/staff actions show action:${ref.slice(2)}\`.`;

export function progressReporter(options: {
  readonly discord: Discord;
  readonly clock: Clock;
  readonly log: Log;
  readonly row: Delivered;
}): (progress: Progress) => Promise<void> {
  const { discord, clock, log, row } = options;
  const ref = `A-${row.id}`;
  let last: string | undefined;
  let lastAt = Number.NEGATIVE_INFINITY;
  let open = row.source === "command" || row.source === "modal";
  const edit = async (content: string) => {
    try {
      await discord.editReply(row.replyToken ?? "", { content });
    } catch (error) {
      open = false;
      log.warn({ err: error, ref }, "Progress not shown; reply unavailable");
    }
  };
  return async (progress) => {
    const now = clock.now();
    if (!open || !live(row, now)) return;
    const expiresAt = row.replyExpiresAt?.getTime() ?? 0;
    if (now.getTime() >= expiresAt - EXPIRY_NOTICE_MS) {
      open = false;
      return edit(expiryText(ref));
    }
    const text = progressText(progress, ref);
    if (text === last || now.getTime() - lastAt < PROGRESS_MS) return;
    last = text;
    lastAt = now.getTime();
    return edit(text);
  };
}
