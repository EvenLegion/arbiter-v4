import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { NO_LONGER_ACTIVE } from "../../discord/replies.ts";
import {
  button,
  command,
  group,
  modal,
  type Route,
} from "../../discord/routes.ts";
import { REASON_MAX_LENGTH, REQUESTED_NAME_MAX_LENGTH } from "./policy.ts";
import { alreadyReviewed, findNameRequest, requestNotFound } from "./store.ts";
import { editModal, REQUESTED_NAME_FIELD } from "./view.ts";

const requestId = z.coerce.number().int().positive();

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
    id: "names:review",
    requires: "staff",
    kind: "action",
    action: { kind: "name.review" },
  }),
  button({
    id: "names:edit",
    requires: "staff",
    kind: "ui",
    async run(ix, app) {
      const id = requestId.safeParse(ix.args[0]);
      if (!id.success) throw new UserError(NO_LONGER_ACTIVE);
      const request = await findNameRequest(app.db, id.data);
      if (request === undefined) throw requestNotFound(id.data);
      if (request.status !== "PENDING") {
        throw alreadyReviewed(request.status, request.reviewerDiscordUserId);
      }
      return ix.showModal(editModal(request, ix.messageId));
    },
  }),
  modal({
    id: "names:rename",
    requires: "staff",
    kind: "action",
    action: { kind: "name.edit" },
    reply: "ephemeral",
  }),
];
