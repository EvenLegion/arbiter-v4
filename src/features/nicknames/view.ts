import type { Refusal } from "../../actions/errors.ts";
import { QUIET, toCsv } from "../../actions/report.ts";
import type { Message } from "../../discord/port.ts";
import { COLOR } from "../rank/view.ts";
import { countSync, type SyncCounts, type SyncRow } from "./policy.ts";
import type { NicknameOutcome } from "./reconcile.ts";

export const PREVIEW_FILE = "nickname-sync-preview.csv";

const SAMPLES = 10;

export const NOT_IN_SERVER =
  "That member is not in this server, or is a bot, so there is no nickname to set. Nothing was changed.";

export const NOT_IN_SERVER_NEXT = "Check you picked the right member.";

export const NOT_STORED_REFUSAL: Refusal = [
  "I have no record of that member yet, so there is no stored nickname to sync. Nothing was changed.",
  "Accepting them with `/staff member accept`, or setting a name with `/staff nickname set`, saves one.",
];

export const NOT_STORED = NOT_STORED_REFUSAL.join(" ");

export const REPLACED =
  "That account has been replaced, so its nickname is left alone.";

export const REPLACED_NEXT = "Use the account that replaced it.";

export function nicknameRemedy(
  userId: string,
  includeStaff: boolean,
  byMember = false,
): string {
  const sync = `\`/staff nickname sync apply:True${includeStaff ? " include_staff:True" : ""}\` with member <@${userId}>`;
  return byMember
    ? `Ask staff to run ${sync}.`
    : `If the name is too long, set a shorter base name with \`/staff nickname set\`. Otherwise set it by hand if they are above my role, or run ${sync}.`;
}

const escape = (text: string) => text.replace(/[\\*_~`|>]/g, "\\$&");

export function nicknameSaved(
  userId: string,
  name: string,
  outcome: NicknameOutcome | undefined,
): string {
  const saved = `Updated the stored nickname for <@${userId}> to **${escape(name)}**`;
  if (outcome === undefined) return `${saved}.`;
  if (outcome.kind === "missing") {
    return `${saved}, but they are no longer in the server, so their Discord nickname was not set.`;
  }
  if (outcome.kind === "skip") {
    return `${saved}. Discord does not let the bot change the server owner's nickname.`;
  }
  return `${saved} and synced their Discord nickname to **${escape(outcome.nickname)}**.`;
}

export function memberSynced(
  userId: string,
  result: { readonly kind: string; readonly nickname: string | null },
): string {
  const nickname = escape(result.nickname ?? "");
  if (result.kind === "set") {
    return `Set <@${userId}>'s nickname to **${nickname}**.`;
  }
  if (result.kind === "unchanged") {
    return `<@${userId}>'s nickname is already **${nickname}**. Nothing was changed.`;
  }
  if (result.kind === "staff") {
    return `<@${userId}> is staff, so their nickname was left alone. Set \`include_staff\` to include them.`;
  }
  if (result.kind === "owner") {
    return `<@${userId}> owns the server, so the bot cannot change their nickname.`;
  }
  return `<@${userId}> left the server, so nothing was changed.`;
}

export const CANNOT_RENAME =
  "The bot may not change this member's nickname: their highest role is above the bot's, or the bot lacks Manage Nicknames.";
export const BECAME_STAFF =
  "Became staff after the plan, so their nickname was left alone.";

export function syncFinished(counts: SyncCounts): string {
  const parts = [`${counts.change} nickname change(s) planned`];
  if (counts.failed > 0) parts.push(`${counts.failed} too long`);
  if (counts.missing > 0) parts.push(`${counts.missing} not in the server`);
  if (counts.skipped_staff > 0)
    parts.push(`${counts.skipped_staff} staff skipped`);
  const unrenamable = counts.skipped_owner + counts.skipped_bot;
  if (unrenamable > 0) parts.push(`${unrenamable} owner or bot skipped`);
  if (counts.replaced > 0) parts.push(`${counts.replaced} replaced`);
  if (counts.change + counts.failed === 0) {
    return `Nickname sync finished. Every nickname is already right (${parts.slice(1).join(", ") || "nothing skipped"}). Nothing was changed.`;
  }
  return `Nickname sync finished: ${parts.join(", ")}.`;
}

const field = (name: string, value: number | string) => ({
  name,
  value: String(value),
  inline: true,
});

const sample = (row: SyncRow) =>
  `${row.current === null ? "(no nickname)" : escape(row.current)} → ${escape(row.planned ?? "")}`;

export function previewView(options: {
  readonly rows: readonly SyncRow[];
  readonly single: boolean;
  readonly includeStaff: boolean;
}): Message {
  const { rows, single, includeStaff } = options;
  if (single && rows.length === 0) return { content: NOT_STORED, ...QUIET };
  const counts = countSync(rows);
  const changes = rows.filter((row) => row.action === "change");
  const more =
    changes.length > SAMPLES
      ? `\n…and ${changes.length - SAMPLES} more in the CSV.`
      : "";
  const description =
    changes.length === 0
      ? "No nickname needs a change."
      : `**Nicknames a sync would change**\n${changes.slice(0, SAMPLES).map(sample).join("\n")}${more}`;
  return {
    content:
      "Preview only: nothing was changed. Run it again with `apply` set to True to apply it. The CSV lists every stored user's plan.",
    embeds: [
      {
        title: "Nickname Sync Preview",
        color: COLOR,
        description,
        fields: [
          field("Mode", single ? "Single member" : "All stored users"),
          field("Include staff", includeStaff ? "Yes" : "No"),
          field("Users", rows.length),
          field("Would change", counts.change),
          field("Unchanged", counts.unchanged),
          field("Skipped staff", counts.skipped_staff),
          field("Skipped by rule", counts.skipped_owner + counts.skipped_bot),
          field("Replaced accounts", counts.replaced),
          field("Missing in server", counts.missing),
          field("Too long (will fail)", counts.failed),
        ],
      },
    ],
    files: [{ name: PREVIEW_FILE, content: previewCsv(rows) }],
    ...QUIET,
  };
}

export function previewCsv(rows: readonly SyncRow[]): string {
  return toCsv([
    [
      "discord_user_id",
      "stored_username",
      "action",
      "current_nickname",
      "planned_nickname",
      "reason",
    ],
    ...rows.map((row) => [
      row.userId,
      row.username,
      row.action,
      row.current,
      row.planned,
      row.reason,
    ]),
  ]);
}
