import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import type { App } from "../../app.ts";
import { button, command, type Route } from "../../discord/routes.ts";
import { meritTotals } from "../merits/store.ts";
import { previewBlockers, rolesToCopy } from "./policy.ts";
import { previewReplacement } from "./store.ts";
import { previewView } from "./view.ts";

const USER_ID = /^(?:<@!?)?(\d{17,20})>?$/;

async function preview(app: App, oldDiscordUserId: string, newId: string) {
  const pair = { oldDiscordUserId, newDiscordUserId: newId };
  const [found, totals, old, next, roles] = await Promise.all([
    previewReplacement(app.db, pair),
    meritTotals(app.db, [oldDiscordUserId, newId]),
    app.discord.getMember(oldDiscordUserId),
    app.discord.getMember(newId),
    app.discord.listRoles(),
  ]);
  const copy =
    next === null
      ? "new_absent"
      : old === null
        ? "old_absent"
        : rolesToCopy({
            oldRoleIds: old.roleIds,
            newRoleIds: next.roleIds,
            roles,
            badges: app.config.badges,
            guildId: app.config.guildId,
          });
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
      const raw = String(ix.options["old_id"] ?? "").trim();
      const oldId = USER_ID.exec(raw)?.[1];
      if (oldId === undefined) {
        throw new UserError(
          "`old_id` must be a Discord user ID or a mention of one.",
        );
      }
      const newId = String(ix.options["member"]);
      await ix.deferReply({ ephemeral: true });
      await app.discord.editReply(ix.token, await preview(app, oldId, newId));
    },
  }),
  button({
    id: "replacement:confirm",
    requires: "staff",
    kind: "action",
    action: { kind: "member.replace" },
  }),
];
