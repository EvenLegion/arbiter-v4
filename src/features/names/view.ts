import {
  ButtonStyle,
  ComponentType,
  TextInputStyle,
  type APIEmbed,
  type APIEmbedField,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Modal } from "../../discord/interactions.ts";
import type { Message } from "../../discord/port.ts";
import { row } from "../rank/view.ts";
import { REQUESTED_NAME_MAX_LENGTH } from "./policy.ts";
import type { NameRequest } from "./store.ts";

const PENDING_COLOR = 0xf59e0b;
const APPROVED_COLOR = 0x22c55e;
const DENIED_COLOR = 0xef4444;

export const REQUESTED_NAME_FIELD = "requested_name";

const STATUS_LABELS = {
  PENDING: "Pending",
  APPROVED: "Approved",
  DENIED: "Denied",
} as const;

function trimmed(value: string, max: number): string {
  const text = value.trim();
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

export function threadName(request: Pick<NameRequest, "id" | "requestedName">) {
  return trimmed(
    `Name Change Request #${request.id} - ${request.requestedName}`,
    100,
  );
}

function embed(
  request: NameRequest,
  options: { readonly reviewerDiscordUserId?: string; readonly at: Date },
): APIEmbed {
  const fields: APIEmbedField[] = [
    {
      name: "Requester",
      value: `<@${request.requesterDiscordUserId}>`,
      inline: false,
    },
    {
      name: "Current Name",
      value: trimmed(request.currentName, 100),
      inline: false,
    },
    {
      name: "Requested Name",
      value: trimmed(request.requestedName, 100),
      inline: false,
    },
    { name: "Reason", value: trimmed(request.reason, 1_000), inline: false },
    { name: "Status", value: STATUS_LABELS[request.status], inline: true },
  ];
  if (options.reviewerDiscordUserId !== undefined) {
    fields.push({
      name: "Reviewed By",
      value: `<@${options.reviewerDiscordUserId}>`,
      inline: true,
    });
  }
  const color =
    request.status === "APPROVED"
      ? APPROVED_COLOR
      : request.status === "DENIED"
        ? DENIED_COLOR
        : PENDING_COLOR;
  return {
    title: "Name Change Request",
    color,
    fields,
    footer: { text: `Request ID: ${request.id}` },
    timestamp: options.at.toISOString(),
  };
}

function buttons(requestId: number, disabled: boolean) {
  return row(
    {
      type: ComponentType.Button,
      style: ButtonStyle.Success,
      label: "Approve",
      custom_id: customId("names:review", requestId, "approve"),
      disabled,
    },
    {
      type: ComponentType.Button,
      style: ButtonStyle.Danger,
      label: "Deny",
      custom_id: customId("names:review", requestId, "deny"),
      disabled,
    },
    {
      type: ComponentType.Button,
      style: ButtonStyle.Secondary,
      label: "Edit Name",
      custom_id: customId("names:edit", requestId),
      disabled,
    },
  );
}

export function reviewMessage(
  request: NameRequest,
  options: {
    readonly pingRoleIds: readonly string[];
    readonly reviewerDiscordUserId?: string;
    readonly at: Date;
  },
): Message {
  const ping = options.pingRoleIds.map((id) => `<@&${id}>`).join(" ");
  return {
    ...(ping === "" ? {} : { content: ping }),
    embeds: [embed(request, options)],
    components: [buttons(request.id, request.status !== "PENDING")],
    allowed_mentions: { roles: [...options.pingRoleIds] },
  };
}

export function reviewedNotice(
  request: NameRequest,
  reviewerDiscordUserId: string,
): Message {
  const verb = request.status === "APPROVED" ? "approved" : "denied";
  return {
    content: `<@${request.requesterDiscordUserId}>, your request was ${verb} by <@${reviewerDiscordUserId}>.`,
    allowed_mentions: { users: [request.requesterDiscordUserId] },
  };
}

export function editedNotice(options: {
  readonly editorDiscordUserId: string;
  readonly previousName: string;
  readonly requestedName: string;
}): Message {
  return {
    content: `<@${options.editorDiscordUserId}> updated requested name from **${trimmed(options.previousName, 100)}** to **${trimmed(options.requestedName, 100)}**.`,
    allowed_mentions: { parse: [] },
  };
}

export function editModal(
  request: Pick<NameRequest, "id" | "requestedName">,
  messageId: string,
): Modal {
  return {
    custom_id: customId("names:rename", request.id, messageId),
    title: "Edit Name Request",
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.TextInput,
            custom_id: REQUESTED_NAME_FIELD,
            label: "Requested Name",
            style: TextInputStyle.Short,
            required: true,
            min_length: 1,
            max_length: REQUESTED_NAME_MAX_LENGTH,
            value: request.requestedName.slice(0, REQUESTED_NAME_MAX_LENGTH),
          },
        ],
      },
    ],
  };
}

export function createdReply(threadId: string, strippedPrefix: boolean) {
  const note = strippedPrefix
    ? "\nNote: I removed your division prefix from the requested name."
    : "";
  return `Name change request created.\nReview thread: <#${threadId}>${note}`;
}
