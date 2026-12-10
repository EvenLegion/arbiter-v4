import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import { QUIET } from "../../actions/report.ts";
import { clip } from "../../discord/message-parts.ts";
import { STALE_CONTROL } from "../../discord/replies.ts";
import { actionStatus } from "../../db/schema/index.ts";
import { ACTION_BUTTONS } from "../../incidents/action-buttons.ts";
import type { App } from "../../app.ts";
import type {
  ButtonInteraction,
  CommandInteraction,
} from "../../discord/interactions.ts";
import { button, command, group, type Route } from "../../discord/routes.ts";
import {
  cancelAction,
  cancelPressAction,
  noAction,
  retryFailedAction,
  retryPressAction,
} from "./actions.ts";
import { actionCounts, statusText } from "./status.ts";
import { actionDetail, recentActions } from "./store.ts";
import { listView, showView } from "./view.ts";

const actionOption = {
  type: ApplicationCommandOptionType.Integer,
  name: "action",
  description: "The action's number: 12 for A-12",
  required: true,
  min_value: 1,
} as const;

async function showAction(
  ix: CommandInteraction | ButtonInteraction,
  app: App,
  id: number,
): Promise<void> {
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new UserError(...STALE_CONTROL);
  }
  await ix.deferReply({ ephemeral: true });
  const found = await actionDetail(app.db, id);
  if (found === undefined) throw new UserError(...noAction(id));
  await app.discord.editReply(ix.token, showView(found.row, found.items));
}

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
  run: (ix, app) => showAction(ix, app, Number(ix.options["action"])),
});

const showButton = button({
  id: ACTION_BUTTONS.show.route,
  requires: "staff",
  kind: "read",
  run: (ix, app) => showAction(ix, app, ACTION_BUTTONS.show.read(ix.args)[0]),
});

const retryButton = button({
  id: ACTION_BUTTONS.retry.route,
  requires: "staff",
  kind: "action",
  action: retryPressAction,
});

const cancelButton = button({
  id: ACTION_BUTTONS.cancel.route,
  requires: "staff",
  kind: "action",
  action: cancelPressAction,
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

const status = command({
  name: "staff status",
  description: "Whether the bot is healthy and what it is doing",
  requires: "staff",
  kind: "read",
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    const counts = await actionCounts(
      app.db,
      app.clock.now(),
      app.actions.bulkKinds,
    );
    await app.discord.editReply(ix.token, {
      content: clip(statusText(app.status(), counts)),
      ...QUIET,
    });
  },
});

export const adminRoutes: readonly Route[] = [
  staffActions,
  list,
  show,
  cancel,
  retry,
  showButton,
  retryButton,
  cancelButton,
  status,
];
