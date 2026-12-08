import { QUIET } from "../../actions/report.ts";
import type { Message } from "../../discord/port.ts";
import type { BadgesPlan } from "../badges/policy.ts";
import { countSync, type SyncRow } from "../nicknames/policy.ts";
import { NOT_STORED, previewCsv } from "../nicknames/view.ts";
import { unsettledNote } from "../divisions/view.ts";
import { COLOR } from "../rank/view.ts";
import type { ProjectedMember, Transform } from "./policy.ts";

const APPLY_HINT =
  "Preview only: nothing was changed. Run it again with `apply` set to True to apply it.";

const field = (name: string, value: number | string) => ({
  name,
  value: String(value),
  inline: true,
});

export function membersSynced(result: {
  readonly settled: boolean;
  readonly members: number;
  readonly added: number;
  readonly removed: number;
  readonly replaced: number;
  readonly nicknames: number;
  readonly badges: number | null;
}): string {
  const badges =
    result.badges === null
      ? "badge roles are not configured, so badges were skipped"
      : `${result.badges} member(s) needed a badge role change`;
  return `Member sync finished: ${result.members} member(s) saved, ${result.added} division membership(s) added and ${result.removed} removed, ${result.replaced} replaced account(s) left alone, ${result.nicknames} nickname change(s), ${badges}.${unsettledNote(result.settled)}`;
}

export function transformFinished(
  transform: Transform,
  counts: Readonly<Record<string, number>>,
): string {
  const count = (key: string) => counts[key] ?? 0;
  return `Nickname ${transform} finished: ${count("change")} changed, ${count("unchanged")} unchanged, ${count("missing")} not in the server, ${count("failed")} failed, ${count("replaced")} replaced and ${count("skipped_owner") + count("skipped_bot")} skipped.`;
}

export function membersPreview(options: {
  readonly members: readonly ProjectedMember[];
  readonly bots: number;
  readonly nicknames: readonly SyncRow[];
  readonly badges: BadgesPlan | null;
}): Message {
  const { members, bots, nicknames, badges } = options;
  const counts = countSync(nicknames);
  const badgeChanges = (badges?.members ?? []).filter((m) => m.change).length;
  return {
    content: APPLY_HINT,
    embeds: [
      {
        title: "Member Sync Preview",
        color: COLOR,
        fields: [
          field("Members", members.length),
          field("Bots skipped", bots),
          field("New users", members.filter((m) => !m.stored).length),
          field(
            "Divisions to change",
            members.filter((m) => m.divisionsChange).length,
          ),
          field("Nicknames to change", counts.change),
          field("Nicknames too long", counts.failed),
          field("Staff skipped", counts.skipped_staff),
          field("Replaced accounts", counts.replaced),
          field(
            "Badges to change",
            badges === null ? "Not configured" : badgeChanges,
          ),
        ],
      },
    ],
    ...QUIET,
  };
}

export const TRANSFORM_FILE = "dev-nickname-transform-preview.csv";

export function transformPreview(options: {
  readonly transform: Transform;
  readonly rows: readonly SyncRow[];
  readonly single: boolean;
}): Message {
  const { transform, rows, single } = options;
  if (single && rows.length === 0) return { content: NOT_STORED, ...QUIET };
  const counts = countSync(rows);
  return {
    content: `${APPLY_HINT} The CSV lists every stored user's plan.`,
    embeds: [
      {
        title: "Nickname Transform Preview",
        color: COLOR,
        fields: [
          field("Transform", transform),
          field("Scope", single ? "Single member" : "All stored users"),
          field("Users", rows.length),
          field("Would change", counts.change),
          field("Unchanged", counts.unchanged),
          field("Missing in server", counts.missing),
          field("Failed", counts.failed),
          field("Replaced accounts", counts.replaced),
          field("Skipped", counts.skipped_owner + counts.skipped_bot),
        ],
      },
    ],
    files: [{ name: TRANSFORM_FILE, content: previewCsv(rows) }],
    ...QUIET,
  };
}
