import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import type { App } from "../../app.ts";
import { button, command, type Route } from "../../discord/routes.ts";
import { meritTotals } from "../merits/store.ts";
import { REPLACEMENT_CONTROLS } from "./controls.ts";
import { parseUserId, previewBlockers, rolesToCopy } from "./policy.ts";
import { membershipRoleIds, previewReplacement } from "./store.ts";
import { capabilityRoleIds } from "../divisions/policy.ts";
import { previewView, type RolePlan } from "./view.ts";

async function preview(app: App, oldDiscordUserId: string, newId: string) {
  const pair = { oldDiscordUserId, newDiscordUserId: newId };
  const [found, totals, old, next, roles, memberships] = await Promise.all([
    previewReplacement(app.db, pair),
    meritTotals(app.db, [oldDiscordUserId, newId]),
    app.discord.fetchMember(oldDiscordUserId),
    app.discord.fetchMember(newId),
    app.discord.listRoles(),
    membershipRoleIds(
      app.db,
      oldDiscordUserId,
      capabilityRoleIds(app.divisions.list()),
    ),
  ]);
  const plan = (oldRoleIds: readonly string[], newRoleIds: readonly string[]) =>
    rolesToCopy({
      oldRoleIds,
      newRoleIds,
      roles,
      badges: app.config.badges,
      guildId: app.config.guildId,
    });
  const copy: RolePlan =
    next === null
      ? "new_absent"
      : old === null
        ? { oldAbsent: plan(memberships, next.roleIds) }
        : plan(old.roleIds, next.roleIds);
  return previewView({
    pair,
    preview: found,
    blockers: previewBlockers(found.blockers, next !== null),
    totals: {
      old: totals.get(oldDiscordUserId) ?? 0,
      new: totals.get(newId) ?? 0,
    },
    roles: copy,
  });
}

export const replacementRoutes: readonly Route[] = [
  command({
    name: "staff member migrate",
    description: "Move an old account's history and roles to a new account",
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: "old_id",
        description: "Discord user ID of the old account (it may have left)",
        required: true,
        max_length: 32,
      },
      {
        type: ApplicationCommandOptionType.User,
        name: "member",
        description: "The new account",
        required: true,
      },
    ],
    requires: "staff",
    kind: "ui",
    async run(ix, app) {
      const oldId = parseUserId(String(ix.options["old_id"] ?? ""));
      if (oldId === undefined) {
        throw new UserError(
          "`old_id` must be a Discord user ID or a mention of one.",
          "Copy the old account's ID and run the command again.",
        );
      }
      const newId = String(ix.options["member"]);
      await ix.deferReply({ ephemeral: true });
      await app.discord.editReply(ix.token, await preview(app, oldId, newId));
    },
  }),
  button({
    id: REPLACEMENT_CONTROLS.confirm.route,
    requires: "staff",
    kind: "action",
    action: { kind: "member.replace" },
  }),
];
