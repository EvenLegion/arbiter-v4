import { progressSchema } from "../../actions/item-summary.ts";
import {
  clip,
  MESSAGE_LIMIT,
  QUIET as quiet,
  renderReport,
  reportSchema,
} from "../../actions/report.ts";
import type { ActionRow } from "../../actions/store.ts";
import type { Message } from "../../discord/port.ts";
import type { ItemCounts, Listed } from "./store.ts";

const HEADER_LIMIT = 600;

const when = (at: Date) => `<t:${Math.floor(at.getTime() / 1000)}:R>`;

const who = (userId: string | null) =>
  userId === null ? "the bot" : `<@${userId}>`;

function progressOf(value: unknown): string {
  const progress = progressSchema.safeParse(value).data;
  if (progress === undefined) return "";
  const { done, failed, warned, skipped, total } = progress;
  return ` · ${done + failed + warned + skipped}/${total}`;
}

export function listView(rows: readonly Listed[]): Message {
  if (rows.length === 0) return { content: "No actions found.", ...quiet };
  const lines = rows.map(
    (row) =>
      `\`A-${row.id}\` ${row.kind} · **${row.status}**${progressOf(row.progress)} · ${who(row.actorDiscordUserId)} ${when(row.createdAt)}`,
  );
  return { content: clip(lines.join("\n")), ...quiet };
}

const DELIVERY: Record<string, string> = {
  reply: "Report: an edit of the caller's reply was attempted.",
  followUp: "Report: a follow-up to the caller was attempted.",
  dm: "Report: a DM to the caller was attempted.",
};

export function showView(row: ActionRow, items: ItemCounts): Message {
  const ended = row.finishedAt !== null;
  const counts = Object.entries(items).map(
    ([status, n]) => `${n} ${status.toLowerCase()}`,
  );
  const lines = [
    `**A-${row.id}** ${row.kind} · **${row.status}**`,
    `Started by ${who(row.actorDiscordUserId)} ${when(row.createdAt)} from a ${row.source}. Failed attempts: ${row.attempts} of ${row.maxAttempts}.`,
    ...(counts.length > 0 ? [`Items: ${counts.join(", ")}.`] : []),
    ...(row.cancelRequestedAt !== null && !ended
      ? [`Cancel requested ${when(row.cancelRequestedAt)}.`]
      : []),
    ...(row.status === "QUEUED" ? [`Next try ${when(row.runAt)}.`] : []),
    ...(row.lastError !== null && row.status !== "SUCCEEDED"
      ? [`Last error: ${row.lastError}`]
      : []),
    ...(ended
      ? [
          DELIVERY[row.reportDeliveredVia ?? ""] ??
            "Report: not delivered; it is only here.",
        ]
      : []),
  ];
  const report = reportSchema.safeParse(row.report).data;
  if (report === undefined)
    return { content: clip(lines.join("\n")), ...quiet };
  const header = clip(lines.join("\n"), HEADER_LIMIT);
  const rendered = renderReport(
    { ...report, ref: undefined },
    MESSAGE_LIMIT - header.length - 2,
  );
  return { ...rendered, content: `${header}\n\n${rendered.content ?? ""}` };
}
