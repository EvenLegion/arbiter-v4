import type { SetupProblem } from "../../actions/setup.ts";
import type { Refusal } from "../../actions/errors.ts";
import { toCsv } from "../../actions/report.ts";
import { badgeRoleEnvName } from "../../config.ts";
import type { Message } from "../../discord/port.ts";
import {
  PLANNED_ACTIONS,
  type BadgeRoleIssue,
  type BadgeRoles,
  type BadgesPlan,
} from "../badges/policy.ts";
import { TIERS } from "./policy.ts";
import { COLOR } from "./view.ts";

export const PREVIEW_FILE = "rank-sync-preview.csv";

const FIELD_LIMIT = 1024;

const SHOWN_LABELS = 10;

export const NOT_CONFIGURED: SetupProblem = {
  what: "no merit badge role is set",
  where:
    "Set the `MERIT_BADGE_<LEVEL>_<SECTION>_ROLE_ID` variables in the bot's environment file and restart it, then staff run the same command again.",
};

export const missingBadgeRoles = (
  issues: readonly BadgeRoleIssue[],
): SetupProblem => ({
  what: "a badge role in my setup no longer exists in Discord",
  where: `Set ${issues
    .map((issue) => {
      const tier = TIERS.find((t) => t.label === issue.label);
      return `\`${tier === undefined ? "MERIT_BADGE_DIVIDER_ROLE_ID" : badgeRoleEnvName(tier)}\``;
    })
    .join(
      ", ",
    )} to an existing role in the bot's environment file and restart it, then staff run the same command again.`,
});

export const NOT_IN_SERVER: Refusal = [
  "Selected user is not in this server, or is a bot.",
  "Pick a member who is in this server.",
];

export const NOTHING_TO_DO =
  "Every member already has the right badge role. Nothing was changed.";

const plural = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export const reconciled = (count: number) =>
  `Rank sync finished. ${plural(count, "member")} needed a badge role change.`;

export const memberReconciled = (userId: string, changed: boolean) =>
  changed
    ? `Updated <@${userId}>'s badge role.`
    : `<@${userId}> already has the right badge role. Nothing was changed.`;

export function notManageable(issues: readonly BadgeRoleIssue[]): Refusal {
  return [
    manageText(issues),
    "Check I have Manage Roles and that those roles are below mine in Server Settings, or ask the bot's owner to fix their IDs, then run the command again.",
  ];
}

function manageText(issues: readonly BadgeRoleIssue[]): string {
  const shared = issues.filter((issue) => issue.problem === "division");
  const sharedText =
    shared.length === 0
      ? ""
      : ` These are also division roles, so configure different roles: ${shared.map((issue) => issue.label).join(", ")}.`;
  const labels = issues
    .filter((issue) => issue.problem !== "division")
    .map((issue) => issue.label);
  if (labels.length === 0)
    return `Arbiter cannot assign badge roles.${sharedText}`;
  const shown = labels.slice(0, SHOWN_LABELS).join(", ");
  const more =
    labels.length > SHOWN_LABELS
      ? ` and ${labels.length - SHOWN_LABELS} more`
      : "";
  return `Arbiter cannot assign these badge roles (missing, managed, or not below Arbiter's highest role): ${shown}${more}.${sharedText}`;
}

function within(lines: readonly string[], limit: number): string {
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const more = `…and ${lines.length - index} more`;
    if ([...kept, line, more].join("\n").length > limit) {
      return [...kept, more].join("\n");
    }
    kept.push(line);
  }
  return kept.join("\n");
}

const ISSUE_TEXT: Record<BadgeRoleIssue["problem"], string> = {
  missing: "role ID not found in this server",
  unmanageable:
    "Arbiter cannot manage it (move it below Arbiter's highest role)",
  division: "it is also a division's role (configure a different role)",
};

const issueLine = (issue: BadgeRoleIssue) =>
  `${issue.label}: ${ISSUE_TEXT[issue.problem]}`;

function roleCheck(roles: BadgeRoles, issues: readonly BadgeRoleIssue[]) {
  if (roles.roleIds.size === 0) {
    return "Not run: no badge role IDs are configured.";
  }
  if (issues.length === 0) {
    return `No problems in ${roles.roleIds.size} configured badge roles.`;
  }
  const lines = [`${issues.length} problem(s):`, ...issues.map(issueLine)];
  return within(lines, FIELD_LIMIT);
}

export function previewView(options: {
  readonly plan: BadgesPlan;
  readonly roles: BadgeRoles;
  readonly issues: readonly BadgeRoleIssue[];
}): Message {
  const { plan, roles, issues } = options;
  const { members } = plan;
  const count = (test: (member: (typeof members)[number]) => boolean) =>
    members.filter(test).length;
  const histogram = TIERS.flatMap((tier) => {
    const n = count((member) => member.earned?.tier === tier.tier);
    return n === 0 ? [] : [`${tier.label} (tier ${tier.tier}): ${n}`];
  });
  const actions = PLANNED_ACTIONS.map(
    (action) => `${action}: ${count((member) => member.action === action)}`,
  );
  const divider =
    roles.dividerRoleId === null
      ? "Not configured"
      : ["add", "remove"]
          .map((action) => `${action}: ${count((m) => m.divider === action)}`)
          .join("\n");
  const replaced =
    plan.replaced === 0
      ? []
      : [
          {
            name: "Replaced accounts (no badge)",
            value: String(plan.replaced),
            inline: true,
          },
        ];
  return {
    content:
      "Preview only: nothing was changed. Run it again with `apply` set to True to apply it. The CSV lists every member's plan.",
    embeds: [
      {
        title: "Rank Sync Preview",
        color: COLOR,
        description: `**Members by earned badge**\n${[
          ...histogram,
          `No badge: ${count((member) => member.earned === null)}`,
        ].join("\n")}`,
        fields: [
          { name: "Members", value: String(members.length), inline: true },
          {
            name: "Members to change",
            value: String(count((member) => member.change)),
            inline: true,
          },
          {
            name: "Badge roles configured",
            value: `${roles.roleIds.size} of ${TIERS.length}`,
            inline: true,
          },
          { name: "Planned actions", value: actions.join("\n"), inline: true },
          { name: "Divider role", value: divider, inline: true },
          ...replaced,
          { name: "Role check", value: roleCheck(roles, issues) },
        ],
      },
    ],
    files: [{ name: PREVIEW_FILE, content: previewCsv(plan) }],
    allowed_mentions: { parse: [] },
  };
}

export function previewCsv(plan: BadgesPlan): string {
  return toCsv([
    [
      "discord_user_id",
      "username",
      "total_merits",
      "earned_tier",
      "earned_badge",
      "earned_role_configured",
      "current_badges",
      "planned_action",
      "planned_divider",
    ],
    ...plan.members.map((member) => [
      member.userId,
      member.username,
      member.total,
      member.earned?.tier ?? null,
      member.earned?.label ?? null,
      member.earned === null ? null : member.roleConfigured ? "yes" : "no",
      member.held.map((tier) => tier.label).join("; "),
      member.action,
      member.divider,
    ]),
  ]);
}

export const RERUN_AFTER_STOP =
  "If any badge was changed, it was not confirmed, so a member given merits during the run may hold two badge roles; run `/staff rank sync apply:True` again.";
