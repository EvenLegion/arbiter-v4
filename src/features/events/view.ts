import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { COLOR, row } from "../rank/view.ts";
import { pendingActionId, type EventState } from "./policy.ts";
import type { EventView, Holder } from "./store.ts";

const STATE_LABELS: Readonly<Record<EventState, string>> = {
  DRAFT: "Draft",
  CANCELLED: "Cancelled",
  ACTIVE: "Active",
  ENDED_PENDING_REVIEW: "Ended Pending Review",
  FINALIZED_WITH_MERITS: "Finalized with Merits",
  FINALIZED_NO_MERITS: "Finalized without Merits",
};

export const stateLabel = (state: EventState) => STATE_LABELS[state];

const control = (
  route: `events:${string}`,
  eventId: number,
  label: string,
  style: ButtonStyle.Primary | ButtonStyle.Success | ButtonStyle.Danger,
  disabled = false,
): APIButtonComponent => ({
  type: ComponentType.Button,
  custom_id: customId(route, eventId),
  label,
  style,
  disabled,
});

function controls(view: EventView): APIButtonComponent[] {
  if (view.state === "DRAFT") {
    return [
      control("events:start", view.id, "Start Event", ButtonStyle.Success),
      control("events:cancel", view.id, "Cancel Event", ButtonStyle.Danger),
    ];
  }
  if (view.state === "ACTIVE") {
    const sent = view.eventPingSentAt !== null;
    return [
      control("events:end", view.id, "End Event", ButtonStyle.Danger),
      control("events:ping", view.id, "Event Ping", ButtonStyle.Primary, sent),
    ];
  }
  return [];
}

export const summaryFooter = (eventId: number) =>
  `Event session ID: ${eventId}`;

export function summaryView(view: EventView): Message {
  const tracked = view.channels
    .filter((c) => c.kind === "PARENT_VC" || c.kind === "CHILD_VC")
    .map((c) => `<#${c.channelId}>`);
  const buttons = controls(view);
  return {
    embeds: [
      {
        title: "Event Tracking Summary",
        color: COLOR,
        fields: [
          { name: "Event Name", value: view.name, inline: false },
          {
            name: "Tier",
            value: `${view.tierName} (${view.meritAmount} merits)`,
            inline: true,
          },
          { name: "State", value: stateLabel(view.state), inline: true },
          { name: "Host", value: `<@${view.hostDiscordUserId}>`, inline: true },
          {
            name: "Tracking Thread",
            value:
              view.threadId === null ? "Not available" : `<#${view.threadId}>`,
            inline: false,
          },
          {
            name: "Tracked Voice Channels",
            value:
              tracked.length > 0
                ? tracked.join("\n")
                : "No channels configured",
            inline: false,
          },
        ],
        footer: { text: summaryFooter(view.id) },
      },
    ],
    components: buttons.length > 0 ? [row(...buttons)] : [],
  };
}

export const threadStarter = (
  tierName: string,
  eventName: string,
): Message => ({
  content: `Initializing event thread for **${tierName} | ${eventName}**...`,
});

export const setupLine = (eventName: string, actorId: string): Message => ({
  content: `Event draft **${eventName}** created by <@${actorId}>.`,
});

export const startLine = (eventName: string, actorId: string): Message => ({
  content: `Event **${eventName}** started by <@${actorId}>.`,
});

export const cancelLine = (eventName: string, actorId: string): Message => ({
  content: `Event draft **${eventName}** was cancelled by <@${actorId}>.`,
});

export function reservedMessage(channelId: string, holder: Holder): string {
  const where =
    pendingActionId(holder.threadId) === null
      ? ` in <#${holder.threadId}>`
      : "";
  return `<#${channelId}> is already reserved by the event **${holder.name}** (${stateLabel(holder.state)})${where}.`;
}

export const setupDone = (eventName: string, threadId: string) =>
  `Event draft **${eventName}** is ready in <#${threadId}>.`;

export const threadFailed = (channelId: string) =>
  `I could not set up the event thread, so I cancelled the draft. <#${channelId}> is free again.`;

export const noLongerDraft = (state: EventState) =>
  `This event is no longer in Draft state (current state: ${stateLabel(state)}).`;

const mainChannel = (parentId: string | null) =>
  parentId === null ? "unknown Main channel" : `<#${parentId}>`;

export const childNotice = (
  actorId: string,
  channelId: string,
  parentId: string | null,
  eventName: string,
): Message => ({
  content: `<@${actorId}> added <#${channelId}> as a sub channel under Main channel ${mainChannel(parentId)} for **${eventName}**.`,
});

export const childAdded = (
  channelId: string,
  parentId: string | null,
  eventName: string,
) =>
  `Added <#${channelId}> as a sub channel under Main channel ${mainChannel(parentId)} for **${eventName}**.`;

export const alreadyTracked = (channelId: string, eventName: string) =>
  `Channel <#${channelId}> is already tracked for event **${eventName}**.`;

export const alreadyParent = (channelId: string, eventName: string) =>
  `Channel <#${channelId}> is already the Main channel for event **${eventName}**.`;
