import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { LADDER_PAGES, TIERS, TIERS_PER_PAGE } from "../rank/policy.ts";
import { COLOR, row } from "../rank/view.ts";
import {
  BREAKDOWN_COLUMNS,
  BREAKDOWN_GROUPS,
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
