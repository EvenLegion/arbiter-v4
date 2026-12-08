import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import { actionStatus } from "../../db/schema/index.ts";
import { command, group, type Route } from "../../discord/routes.ts";
import { cancelAction, retryFailedAction } from "./actions.ts";
import { actionDetail, recentActions } from "./store.ts";
import { listView, showView } from "./view.ts";

const actionOption = {
  type: ApplicationCommandOptionType.Integer,
  name: "action",
  description: "The action's number: 12 for A-12",
  required: true,
  min_value: 1,
} as const;

const staffActions = group({
  name: "staff actions",
  description: "What the bot was asked to do, and how it went",
});

const list = command({
  name: "staff actions list",
  description: "List the most recent actions",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "status",
      description: "Only actions with this status",
      required: false,
      choices: actionStatus.enumValues.map((value) => ({ name: value, value })),
    },
  ],
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    const wanted = ix.options["status"];
    const status = actionStatus.enumValues.find((value) => value === wanted);
    await ix.deferReply({ ephemeral: true });
    const rows = await recentActions(app.db, status);
    await app.discord.editReply(ix.token, listView(rows));
  },
});

const show = command({
  name: "staff actions show",
  description: "Show one action's report and items",
  options: [actionOption],
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    const id = Number(ix.options["action"]);
    await ix.deferReply({ ephemeral: true });
    const found = await actionDetail(app.db, id);
    if (found === undefined) throw new UserError(`There is no action A-${id}.`);
    await app.discord.editReply(ix.token, showView(found.row, found.items));
  },
});

const cancel = command({
  name: "staff actions cancel",
  description: "Stop a queued or running action at its next checkpoint",
  options: [actionOption],
  requires: "staff",
  kind: "action",
  action: cancelAction,
  reply: "ephemeral",
});

const retry = command({
  name: "staff actions retry",
  description: "Restart a failed action, keeping the steps it already finished",
  options: [actionOption],
  requires: "staff",
  kind: "action",
  action: retryFailedAction,
  reply: "ephemeral",
});

export const adminRoutes: readonly Route[] = [
  staffActions,
  list,
  show,
  cancel,
  retry,
];
