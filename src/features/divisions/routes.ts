import {
  ApplicationCommandOptionType,
  ChannelType,
  type APIApplicationCommandBasicOption,
} from "discord-api-types/v10";
import {
  autocomplete,
  button,
  command,
  group,
  type Route,
} from "../../discord/routes.ts";
import {
  addDivision,
  postSelector,
  removeDivision,
  selectDivision,
  syncDivisions,
} from "./actions.ts";
import { projectMembers } from "../dev/policy.ts";
import { syncUsers } from "../nicknames/store.ts";
import { divisionChoices, grantsCapability } from "./policy.ts";
import { DIVISION_CONTROLS } from "./controls.ts";
import { breakdownByDivision } from "./store.ts";
import { breakdownView, divisionSyncPreview } from "./view.ts";

const staffDivision = group({
  name: "staff division",
  description: "Division tools",
});

const breakdown = command({
  name: "staff division breakdown",
  description: "List how many members hold each merit badge, by division",
  options: [
    {
      type: ApplicationCommandOptionType.Boolean,
      name: "public",
      description: "Whether to post the response publicly. Defaults to false.",
      required: false,
    },
  ],
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: ix.options["public"] !== true });
    await app.discord.editReply(
      ix.token,
      breakdownView({
        page: 1,
        breakdown: await breakdownByDivision(app.db),
      }),
    );
  },
});

const sync = command({
  name: "staff division sync",
  description:
    "Preview or apply division memberships from every member's Discord roles",
  options: [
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
  choose: (options) => (options["apply"] === true ? syncDivisions : null),
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    await app.divisions.load();
    const [members, stored] = await Promise.all([
      app.discord.listMembers(),
      syncUsers(app.db),
    ]);
    const projected = projectMembers(app.divisions.list(), members, stored);
    await app.discord.editReply(ix.token, divisionSyncPreview(projected));
  },
});

const page = button({
  id: DIVISION_CONTROLS.breakdown.route,
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    await ix.deferUpdate();
    await app.discord.editReply(
      ix.token,
      breakdownView({
        page: DIVISION_CONTROLS.breakdown.read(ix.args)[0],
        breakdown: await breakdownByDivision(app.db),
      }),
    );
  },
});

const postSelectorCommand = command({
  name: "staff division post-selector",
  description: "Post the Navy, Marines and Support division selection message",
  options: [
    {
      type: ApplicationCommandOptionType.Channel,
      name: "channel",
      description: "Channel to post the selection message in",
      required: true,
      channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
    },
  ],
  requires: "staff",
  kind: "action",
  action: postSelector,
  reply: "ephemeral",
});

const select = button({
  id: DIVISION_CONTROLS.select.route,
  requires: "legionnaire",
  kind: "action",
  action: selectDivision,
});

const membershipOptions = (
  verb: "add" | "remove",
): APIApplicationCommandBasicOption[] => [
  {
    type: ApplicationCommandOptionType.User,
    name: "member",
    description: "Member whose division to change",
    required: true,
  },
  {
    type: ApplicationCommandOptionType.String,
    name: "division",
    description: `Division to ${verb}`,
    required: true,
    autocomplete: true,
  },
  {
    type: ApplicationCommandOptionType.Boolean,
    name: "sync_nickname",
    description:
      "Whether to sync the member's nickname after the change. Defaults to true.",
    required: false,
  },
];

const membershipRoutes = (
  verb: "add" | "remove",
  action: typeof addDivision,
): Route[] => {
  const name = `staff division ${verb}`;
  return [
    command({
      name,
      description:
        verb === "add"
          ? "Add a division to a member: its role, or its membership when it has no role"
          : "Remove a division from a member: its role, or its membership when it has no role",
      options: membershipOptions(verb),
      requires: "staff",
      kind: "action",
      action,
      reply: "ephemeral",
    }),
    autocomplete({
      command: name,
      option: "division",
      requires: "staff",
      run: async (ix, app) => {
        const all = app.divisions.list();
        const offered =
          verb === "add" ? all.filter((d) => !grantsCapability(d, all)) : all;
        return divisionChoices(offered, ix.focused.value);
      },
    }),
  ];
};

export const divisionRoutes: readonly Route[] = [
  staffDivision,
  breakdown,
  page,
  postSelectorCommand,
  select,
  ...membershipRoutes("add", addDivision),
  ...membershipRoutes("remove", removeDivision),
  sync,
];
