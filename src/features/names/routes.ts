import { ApplicationCommandOptionType } from "discord-api-types/v10";
import {
  button,
  command,
  group,
  modal,
  type Route,
} from "../../discord/routes.ts";
import { NAME_CONTROLS } from "./controls.ts";
import { REASON_MAX_LENGTH, REQUESTED_NAME_MAX_LENGTH } from "./policy.ts";
import { alreadyReviewed, findNameRequest, requestNotFound } from "./store.ts";
import { editModal, REQUESTED_NAME_FIELD } from "./view.ts";

export const nameRoutes: readonly Route[] = [
  group({ name: "ticket", description: "Ticket commands." }),
  command({
    name: "ticket name_change",
    description:
      "Request a nickname change (base name only, no division prefix).",
    options: [
      {
        type: ApplicationCommandOptionType.String,
        name: REQUESTED_NAME_FIELD,
        description:
          'Base nickname only (no prefix, "|", spaces, or merit-rank symbol)',
        required: true,
        min_length: 1,
        max_length: REQUESTED_NAME_MAX_LENGTH,
      },
      {
        type: ApplicationCommandOptionType.String,
        name: "reason",
        description: "Reason for the request",
        required: true,
        min_length: 1,
        max_length: REASON_MAX_LENGTH,
      },
    ],
    requires: "member",
    kind: "action",
    action: { kind: "name.request" },
    reply: "ephemeral",
  }),
  button({
    id: NAME_CONTROLS.review.route,
    requires: "staff",
    kind: "action",
    action: { kind: "name.review" },
  }),
  button({
    id: NAME_CONTROLS.edit.route,
    requires: "staff",
    kind: "ui",
    async run(ix, app) {
      const [id] = NAME_CONTROLS.edit.read(ix.args);
      const request = await findNameRequest(app.db, id);
      if (request === undefined) throw requestNotFound(id);
      if (request.status !== "PENDING") {
        throw alreadyReviewed(request.status, request.reviewerDiscordUserId);
      }
      return ix.showModal(editModal(request, ix.messageId));
    },
  }),
  modal({
    id: NAME_CONTROLS.rename.route,
    requires: "staff",
    kind: "action",
    action: { kind: "name.edit" },
    reply: "ephemeral",
  }),
];
