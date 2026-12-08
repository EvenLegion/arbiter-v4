import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { command, group, type Route } from "../../discord/routes.ts";
import {
  readSyncPlan,
  setNickname,
  syncMemberNickname,
  syncNicknames,
} from "./actions.ts";
import { NICKNAME_MAX_LENGTH } from "./policy.ts";
import { previewView } from "./view.ts";

const memberOption = (required: boolean, description: string) =>
  ({
    type: ApplicationCommandOptionType.User,
    name: "member",
    description,
    required,
  }) as const;

const set = command({
  name: "staff nickname set",
  description: "Change a member's stored base nickname and sync it",
  options: [
    memberOption(true, "Member to rename"),
    {
      type: ApplicationCommandOptionType.String,
      name: "name",
      description: "New base nickname (their Star Citizen name)",
      required: true,
      min_length: 1,
      max_length: NICKNAME_MAX_LENGTH,
    },
  ],
  requires: "staff",
  kind: "action",
  action: setNickname,
  reply: "ephemeral",
});

const sync = command({
  name: "staff nickname sync",
  description: "Preview or apply computed nicknames for every member, or one",
  options: [
    memberOption(false, "Only this member"),
    {
      type: ApplicationCommandOptionType.Boolean,
      name: "include_staff",
      description: "Include staff members (default: skip them)",
      required: false,
    },
    {
      type: ApplicationCommandOptionType.Boolean,
      name: "apply",
      description: "Apply the changes (default: preview only)",
      required: false,
    },
  ],
  requires: "staff",
  kind: "choose",
  reply: "ephemeral",
  choose: (options) => {
    if (options["apply"] !== true) return null;
    return typeof options["member"] === "string"
      ? syncMemberNickname
      : syncNicknames;
  },
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    const member = ix.options["member"];
    const single = typeof member === "string";
    const includeStaff = ix.options["include_staff"] === true;
    const rows = await readSyncPlan(app, {
      ...(single ? { member } : {}),
      includeStaff,
    });
    await app.discord.editReply(
      ix.token,
      previewView({ rows, single, includeStaff }),
    );
  },
});

export const nicknameRoutes: readonly Route[] = [
  group({ name: "staff nickname", description: "Nickname tools" }),
  set,
  sync,
];
