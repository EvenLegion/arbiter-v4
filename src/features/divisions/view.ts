import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { QUIET } from "../../actions/report.ts";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { LADDER_PAGES, TIERS, TIERS_PER_PAGE } from "../rank/policy.ts";
import { COLOR, row } from "../rank/view.ts";
import type { Division } from "../members/divisions.ts";
import type { NicknameOutcome } from "../nicknames/reconcile.ts";
import type { ProjectedMember } from "../dev/policy.ts";
import type { MembershipSync } from "./sync.ts";
import {
  BREAKDOWN_COLUMNS,
  BREAKDOWN_GROUPS,
  LEAVE,
  type Breakdown,
} from "./policy.ts";

const HEADER = "Badge";

function table(
  rows: readonly { readonly label: string; readonly cells: string[] }[],
  labels: readonly string[],
): string {
  const labelWidth = Math.max(
    HEADER.length,
    ...rows.map((r) => r.label.length),
  );
  const widths = labels.map((label, index) =>
    Math.max(label.length, ...rows.map((r) => r.cells[index]?.length ?? 0)),
  );
  const line = (label: string, cells: readonly string[]) =>
    [
      label.padEnd(labelWidth),
      ...cells.map((cell, index) => cell.padStart(widths[index] ?? 0)),
    ].join(" ");
  return [
    line(HEADER, labels),
    ...rows.map((r) => line(r.label, r.cells)),
  ].join("\n");
}

const pageButton = (label: string, target: number): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Secondary,
  label,
  custom_id: customId("divisions:breakdown", target),
  disabled: target < 1 || target > LADDER_PAGES,
});

export function breakdownView(options: {
  readonly page: number;
  readonly breakdown: Breakdown;
}): Message {
  const { page, breakdown } = options;
  const tiers = TIERS.slice((page - 1) * TIERS_PER_PAGE, page * TIERS_PER_PAGE);
  const first = tiers[0]?.levelName ?? "";
  const last = tiers.at(-1)?.levelName ?? "";
  return {
    embeds: [
      {
        title: `Merit Badge List (${first}-${last})`,
        color: COLOR,
        description:
          "Counts are based on current merit totals and DB division memberships.",
        footer: { text: `Page ${page}/${LADDER_PAGES}` },
        fields: BREAKDOWN_GROUPS.map((group) => {
          const indexes = group.columns.map((c) =>
            BREAKDOWN_COLUMNS.indexOf(c),
          );
          const rows = tiers.map((tier) => ({
            label: tier.label,
            cells: indexes.map((i) =>
              String(breakdown[tier.tier - 1]?.[i] ?? 0),
            ),
          }));
          return {
            name: group.name,
            value: [
              "```text",
              table(
                rows,
                group.columns.map((c) => c.label),
              ),
              "```",
            ].join("\n"),
            inline: false,
          };
        }),
      },
    ],
    components: [
      row(
        pageButton("Prev", page - 1),
        {
          type: ComponentType.Button,
          style: ButtonStyle.Secondary,
          label: `Page ${page}/${LADDER_PAGES}`,
          custom_id: customId("divisions:position", page),
          disabled: true,
        },
        pageButton("Next", page + 1),
      ),
    ],
  };
}

const SELECTOR_COPY: Readonly<
  Record<string, (roleId: string) => readonly [string, string, string]>
> = {
  NVY: (roleId) => [
    "**The Legion's aerospace combat force**",
    `<@&${roleId}> secure and dominate the battlespace above the fight through fighter cover, gunship firepower, escort, interdiction, and rapid transport where it matters most.`,
    "In this Division, you might: fly fighters/interceptors, crew gunships, escort dropships/transports, provide close air support, run strike missions, and move personnel or cargo under threat.",
  ],
  MRN: (roleId) => [
    "**The Legion's ground assault force**",
    `<@&${roleId}> seize and hold objectives through coordinated infantry and armored action, from bunker clears to hard-point pushes in contested zones.`,
    "In this Division, you might: breach bunkers, assault fortified positions, operate tanks/ground vehicles, secure objectives, hold defensive lines, and execute mechanized infantry operations.",
  ],
  SUP: (roleId) => [
    "**The Legion's logistics and sustainment force**",
    `<@&${roleId}> keeps the Legion operational by supplying fuel, materials, repairs, and economic throughput across mining, salvage, transport, trade, and engineering.`,
    "In this Division, you might: mine/refine resources, salvage wrecks, haul cargo, coordinate logistics, run trade routes, maintain/repair ships, refuel forces, and support infrastructure/crafting operations.",
  ],
};

const SPACER = { name: "\u200B", value: "\u200B", inline: false } as const;

const emojiOf = (d: Division) =>
  d.emojiName === null
    ? undefined
    : { name: d.emojiName, ...(d.emojiId === null ? {} : { id: d.emojiId }) };

export function selectorView(options: {
  readonly divisions: readonly (Division & {
    readonly discordRoleId: string;
  })[];
  readonly legionnaireRoleId: string | null;
}): Message {
  const shown = options.divisions.flatMap((d) => {
    const copy = SELECTOR_COPY[d.code];
    return copy === undefined ? [] : [{ d, copy: copy(d.discordRoleId) }];
  });
  const legionnaires =
    options.legionnaireRoleId === null
      ? "Legionnaires"
      : `<@&${options.legionnaireRoleId}>`;
  const buttons = shown.map(({ d }): APIButtonComponent => {
    const emoji = emojiOf(d);
    return {
      type: ComponentType.Button,
      style: ButtonStyle.Primary,
      label: d.name,
      custom_id: customId("divisions:select", d.code),
      ...(emoji === undefined ? {} : { emoji }),
    };
  });
  return {
    embeds: [
      {
        title: "DIVISION SELECTION",
        description: `_Only ${legionnaires} may select. You may choose **ONE** division._\n\n`,
        color: 0x3b82f6,
        fields: [
          SPACER,
          ...shown.flatMap(({ d, copy }) => {
            const icon =
              d.emojiName === null || d.emojiId === null
                ? ""
                : `<:${d.emojiName}:${d.emojiId}> `;
            return [
              {
                name: `${icon}**Division: ${d.name}**`,
                value: copy.join("\n\n"),
                inline: false,
              },
              SPACER,
            ];
          }),
        ],
      },
      {
        title: "📌 DIVISION SELECTION INSTRUCTIONS",
        color: 0xf59e0b,
        description: [
          "✅ Click a division button to join your division.",
          "",
          "🔄 Click a different division button to switch divisions.",
          "",
          "❌ Click _Leave Division_ to leave your division.",
          "",
        ].join("\n"),
      },
    ],
    components: [
      row(...buttons, {
        type: ComponentType.Button,
        style: ButtonStyle.Danger,
        label: "Leave Division",
        custom_id: customId("divisions:select", LEAVE),
      }),
    ],
  };
}

export function nicknameLine(
  sync: boolean,
  outcome: NicknameOutcome | undefined,
  tooLong: string | undefined,
): string | undefined {
  if (!sync) return "Nickname sync skipped by option.";
  if (tooLong !== undefined) return tooLong;
  if (outcome === undefined || outcome.kind === "missing") return undefined;
  if (outcome.kind === "set")
    return `Nickname synced to \`${outcome.nickname}\`.`;
  if (outcome.kind === "unchanged") {
    return `Nickname already matched \`${outcome.nickname}\`.`;
  }
  return "Nickname left alone: the server owner's nickname cannot be changed.";
}

const field = (name: string, value: number) => ({
  name,
  value: String(value),
  inline: true,
});

export function divisionSyncPreview(
  members: readonly ProjectedMember[],
): Message {
  return {
    content:
      "Preview only: nothing was changed. Run it again with `apply` set to True to apply it.",
    embeds: [
      {
        title: "Division Sync Preview",
        color: COLOR,
        fields: [
          field("Members", members.length),
          field("New users", members.filter((m) => !m.stored).length),
          field(
            "Divisions to change",
            members.filter((m) => m.divisionsChange).length,
          ),
          field(
            "Replaced accounts",
            members.filter((m) => m.user.replaced).length,
          ),
        ],
      },
    ],
    ...QUIET,
  };
}

export const unsettledNote = (settled: boolean) =>
  settled
    ? ""
    : " Roles were still changing on the last check; run it again to confirm.";

export function divisionsSynced(result: MembershipSync): string {
  const unsettled = unsettledNote(result.settled);
  return `Division sync finished: ${result.members} member(s) checked, ${result.added} division membership(s) added and ${result.removed} removed, ${result.replaced} replaced account(s) left alone.${unsettled} Nicknames were not changed; run \`/staff nickname sync\` with \`apply\` set to True to update their prefixes.`;
}
