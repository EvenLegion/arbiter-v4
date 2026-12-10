import { createHash } from "node:crypto";
import type { Clock } from "../clock.ts";
import { badgeEmojiEnvName, type Config } from "../config.ts";
import { plural } from "../discord/message-parts.ts";
import type { ChannelAccess, Discord, Emoji, Role } from "../discord/port.ts";
import { configuredBadgeRoles } from "../features/badges/policy.ts";
import { TIERS } from "../features/rank/policy.ts";
import type { Log } from "../log.ts";
import type { Incident } from "./render.ts";
import { slotNonce } from "./reporter.ts";

export type ChannelUse = "link" | "send" | "threads" | "incidents";

export interface CheckedChannel {
  readonly variable: string;
  readonly id: string;
  readonly use: ChannelUse;
  readonly access: ChannelAccess | null;
}

export interface CheckedRole {
  readonly kind: "badge" | "division";
  readonly label: string;
  readonly id: string;
}

const BODY_BUDGET = 1_800;

const NEEDS: Record<ChannelUse, readonly (keyof ChannelAccess)[]> = {
  link: [],
  send: ["send", "embed"],
  threads: ["readHistory", "startThreads", "sendInThreads", "embed"],
  incidents: ["send", "embed", "attach"],
};

const RIGHT_NAMES: Record<keyof ChannelAccess, string> = {
  view: "view it",
  readHistory: "read message history",
  send: "send messages",
  startThreads: "start threads",
  sendInThreads: "send messages in threads",
  embed: "embed links",
  attach: "attach files",
};

const missingRights = (use: ChannelUse, access: ChannelAccess): string[] =>
  NEEDS[use].filter((right) => !access[right]).map((r) => RIGHT_NAMES[r]);

export function setupFindings(
  channels: readonly CheckedChannel[],
  roles: readonly CheckedRole[],
  guildRoles: readonly Role[],
): string[] {
  const findings: string[] = [];
  for (const { variable, id, use, access } of channels) {
    if (access === null) {
      findings.push(
        `\`${variable}\` (${id}) is not a channel I can find in this server; if it is an archived thread, I could not check it.`,
      );
      continue;
    }
    if (!access.view) {
      findings.push(`I cannot see <#${id}> (\`${variable}\`).`);
      continue;
    }
    const missing = missingRights(use, access);
    if (missing.length > 0) {
      findings.push(
        `I cannot ${missing.join(", ")} in <#${id}> (\`${variable}\`).`,
      );
    }
  }
  const byId = new Map(guildRoles.map((role) => [role.id, role]));
  for (const kind of ["badge", "division"] as const) {
    const ofKind = roles.filter((role) => role.kind === kind);
    const gone = ofKind.filter((r) => !byId.has(r.id));
    if (gone.length > 0) {
      findings.push(
        `${plural(gone.length, `${kind} role does`, `${kind} roles do`)} not exist: ${gone.map((r) => `${r.label} (${r.id})`).join(", ")}.`,
      );
    }
    const stuck = ofKind.filter((r) => byId.get(r.id)?.manageable === false);
    if (stuck.length > 0) {
      findings.push(
        `I cannot assign ${plural(stuck.length, `${kind} role`, `${kind} roles`)}; each sits above my highest role, is managed by an integration, or I lack Manage Roles: ${stuck.map((r) => `<@&${r.id}>`).join(", ")}.`,
      );
    }
  }
  return findings;
}

export function pingRoleFindings(
  roleId: string | undefined,
  guildRoles: readonly Role[],
): string[] {
  if (roleId === undefined || guildRoles.some((role) => role.id === roleId)) {
    return [];
  }
  return [
    `\`ERROR_PING_ROLE_ID\` (${roleId}) is not a role in this server, so new problems in the error channel ping no one.`,
  ];
}

export function emojiFindings(
  emojiIds: ReadonlyMap<number, string>,
  emojis: readonly Emoji[],
): string[] {
  const byId = new Map(emojis.map((emoji) => [emoji.id, emoji]));
  return TIERS.flatMap((tier) => {
    const id = emojiIds.get(tier.tier);
    if (id === undefined) return [];
    const setting = `\`${badgeEmojiEnvName(tier)}\` (${id})`;
    const emoji = byId.get(id);
    if (emoji === undefined) {
      return [
        `The ${tier.label} badge emoji ${setting} is not one I can use, so it shows as text.`,
      ];
    }
    if (emoji.animated) {
      return [
        `The ${tier.label} badge emoji ${setting} is animated, so it shows broken.`,
      ];
    }
    return [];
  });
}

function fitted(findings: readonly string[]): string {
  const lines: string[] = [];
  let used = 0;
  for (const [index, finding] of findings.entries()) {
    const whole = `- ${finding}`;
    const line =
      index === 0 && whole.length > BODY_BUDGET
        ? `${whole.slice(0, BODY_BUDGET - 2)}…`
        : whole;
    if (used + line.length + 1 > BODY_BUDGET) {
      lines.push(`…and ${findings.length - index} more in the log.`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}

export function selfCheckIncident(
  findings: readonly string[],
  at: number,
): Incident {
  const digest = createHash("sha256").update(findings.join("\n")).digest("hex");
  return {
    key: "self-check",
    severity: "warning",
    title: `Setup check: ${plural(findings.length, "problem", "problems")}`,
    body: fitted(findings),
    todo: "Fix the setting or the server, then restart me to check again.",
    nonce: slotNonce(`self-check:${digest}`, at),
  };
}

export interface SelfCheck {
  run(): Promise<readonly string[]>;
  findings(): readonly string[] | undefined;
}

export function createSelfCheck(options: {
  readonly discord: Discord;
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly divisions: () => readonly {
    readonly code: string;
    readonly discordRoleId: string | null;
  }[];
  readonly report: (incident: Incident) => void;
}): SelfCheck {
  const { discord, config, clock, log, divisions, report } = options;
  const { channels: ids } = config;
  let last: readonly string[] | undefined;
  const settings: readonly [string, string | undefined, ChannelUse][] = [
    ["WELCOME_CHANNEL_ID", ids.welcome, "send"],
    ["WELCOME_RULES_CHANNEL_ID", ids.welcomeRules, "link"],
    ["WELCOME_RECRUITMENT_CHANNEL_ID", ids.welcomeRecruitment, "link"],
    ["WELCOME_CHARTER_CHANNEL_ID", ids.welcomeCharter, "link"],
    ["WELCOME_NEW_PLAYERS_CHANNEL_ID", ids.welcomeNewPlayers, "link"],
    ["BOT_REQUESTS_CHANNEL_ID", ids.botRequests, "threads"],
    ["EVENT_TRACKING_CHANNEL_ID", ids.eventTracking, "threads"],
    ["EVENT_PING_CHANNEL_ID", ids.eventPing, "send"],
    ["ERROR_CHANNEL_ID", ids.error, "incidents"],
  ];
  return {
    async run() {
      const channels = await Promise.all(
        settings.flatMap(([variable, id, use]) =>
          id === undefined
            ? []
            : [
                discord
                  .channelAccess(id)
                  .then((access) => ({ variable, id, use, access })),
              ],
        ),
      );
      const roles: CheckedRole[] = [
        ...configuredBadgeRoles(config.badges).map(({ label, roleId }) => ({
          kind: "badge" as const,
          label,
          id: roleId,
        })),
        ...divisions().flatMap((division) =>
          division.discordRoleId === null
            ? []
            : [
                {
                  kind: "division" as const,
                  label: division.code,
                  id: division.discordRoleId,
                },
              ],
        ),
      ];
      const emojiIds = config.badges.emojiIds;
      const guildRoles = await discord.listRoles();
      const findings = [
        ...setupFindings(channels, roles, guildRoles),
        ...pingRoleFindings(config.errorPingRoleId, guildRoles),
        ...(emojiIds.size === 0
          ? []
          : emojiFindings(emojiIds, await discord.listEmojis())),
      ];
      last = findings;
      for (const finding of findings) log.warn({ finding }, "Setup check");
      if (findings.length > 0) {
        report(selfCheckIncident(findings, clock.now().getTime()));
      }
      return findings;
    },
    findings: () => last,
  };
}
