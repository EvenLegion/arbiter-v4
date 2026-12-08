import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { QUIET } from "../../actions/report.ts";
import type { Config } from "../../config.ts";
import { customId } from "../../discord/custom-id.ts";
import type { Message } from "../../discord/port.ts";
import { COLOR, row } from "../rank/view.ts";
import { feedbackUrl, pendingActionId, type EventState } from "./policy.ts";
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
  ...QUIET,
});

export const setupLine = (eventName: string, actorId: string): Message => ({
  content: `Event draft **${eventName}** created by <@${actorId}>.`,
  ...QUIET,
});

export const startLine = (eventName: string, actorId: string): Message => ({
  content: `Event **${eventName}** started by <@${actorId}>.`,
  ...QUIET,
});

export const endLine = (eventName: string, actorId: string): Message => ({
  content: `Event **${eventName}** was ended by <@${actorId}> and moved to review.`,
  ...QUIET,
});

export const ENDED_CHANNEL_NAME = "Post Event Hangout";

export function feedbackMessage(
  events: Config["events"],
  eventName: string,
): Message | null {
  if (events.feedbackFormUrl === undefined) return null;
  const url = feedbackUrl(events.feedbackFormUrl, eventName);
  const salute =
    events.saluteEmojiId === undefined
      ? ""
      : ` <:LgnSalute:${events.saluteEmojiId}>`;
  return {
    content: [
      `Thank you for attending the event${salute}`,
      `Please fill out [this form](${url}) to provide feedback on the event`,
    ].join("\n"),
    ...QUIET,
  };
}

export const cancelLine = (eventName: string, actorId: string): Message => ({
  content: `Event draft **${eventName}** was cancelled by <@${actorId}>.`,
  ...QUIET,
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
  `Not started: I could not set up the event thread, so I cancelled the draft and <#${channelId}> is free again. Run \`/event setup\` again; if it fails the same way, ask staff to check my permissions in the tracking channel.`;

export const setupFailedKept = (state: EventState) =>
  `I could not set up the event thread. The event is now ${stateLabel(state)}, so I left it as it is.`;

export const STILL_SETTING_UP =
  "This draft is still being set up. Try again once its thread appears, or cancel the draft.";

export const noLongerIn = (expected: EventState, state: EventState) =>
  `This event is no longer in ${stateLabel(expected)} state (current state: ${stateLabel(state)}).`;

const mainChannel = (parentId: string | null) =>
  parentId === null ? "unknown Main channel" : `<#${parentId}>`;

export const childNotice = (
  actorId: string,
  channelId: string,
  parentId: string | null,
  eventName: string,
): Message => ({
  content: `<@${actorId}> added <#${channelId}> as a sub channel under Main channel ${mainChannel(parentId)} for **${eventName}**.`,
  ...QUIET,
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

export const pingMessage = (
  roleId: string,
  eventName: string,
  parentChannelId: string,
): Message => ({
  content: `<@&${roleId}> **${eventName}** event has started! Please join <#${parentChannelId}> if you're interested in attending.`,
  allowed_mentions: { parse: [], roles: [roleId], users: [] },
});

export const pingAudit = (
  eventName: string,
  actorId: string,
  outcome: string,
): Message => ({
  content: `Event Ping for **${eventName}** ${outcome} (requested by <@${actorId}>).`,
  ...QUIET,
});

export const PING_SENT = "succeeded";

export const PING_REFUSED =
  "failed before Discord accepted the announcement; retry is allowed";

export function pingRefusal(
  found:
    { readonly state: EventState; readonly sentAt: Date | null } | undefined,
): string {
  if (found === undefined) return "Event session not found.";
  if (found.state !== "ACTIVE") {
    return `This event is no longer active (current state: ${stateLabel(found.state)}).`;
  }
  if (found.sentAt !== null)
    return "This event has already sent its Event Ping.";
  return "This event no longer has a tracked parent voice channel.";
}

export const pingNotSent = (reason: string) =>
  `Event Ping failed before Discord accepted it: ${reason} Nothing was sent; please try again.`;

export const pingUnconfirmed = (channelId: string) =>
  `Ping not confirmed: Discord did not confirm that the Event Ping was sent. Check <#${channelId}>. The button stays disabled so the role is not pinged twice; if the ping is missing, ping the role there by hand.`;

export const summaryRemedy = (eventId: number) =>
  `Fix the cause above, then run \`/staff event resync event:${eventId}\` to update the summary in the tracking thread; the one in the voice channel stays as it is.`;

export const resyncRemedy = (eventId: number) =>
  `Fix the cause above, then run \`/staff event resync event:${eventId}\` to post it again.`;
