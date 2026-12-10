import {
  ButtonStyle,
  ComponentType,
  type APIButtonComponent,
} from "discord-api-types/v10";
import { UserError, type Refusal } from "../../actions/errors.ts";
import { QUIET } from "../../actions/report.ts";
import type { Config } from "../../config.ts";
import type { Message } from "../../discord/port.ts";
import { COLOR, row } from "../../discord/message-parts.ts";
import { feedbackUrl, pendingActionId, type EventState } from "./policy.ts";
import { EVENT_CONTROLS, type EventControl } from "./controls.ts";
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

const CURRENT_BUTTONS =
  "Use the buttons on the newest summary in the event thread.";

const STATE_NEXT: Readonly<Record<EventState, string>> = {
  DRAFT: CURRENT_BUTTONS,
  ACTIVE: CURRENT_BUTTONS,
  ENDED_PENDING_REVIEW: "Use the review message in the event thread.",
  CANCELLED: "Nothing more to do.",
  FINALIZED_WITH_MERITS: "Nothing more to do.",
  FINALIZED_NO_MERITS: "Nothing more to do.",
};

export const nextFor = (state: EventState) => STATE_NEXT[state];

export const eventNotFound = () =>
  new UserError(
    "I could not find that event.",
    "Check the event ID. Nothing was changed.",
  );

export const THREAD_REMEDY =
  "Check the event thread. I will not send it again.";

export const TIMELINE_REMEDY =
  "Check the event thread and the voice channels' chats. I will not send it again.";

export const FEEDBACK_REMEDY =
  "Check the voice channels' chats. I will not send it again.";

export const NOTICE_REMEDY =
  "Check the event thread and the channels. I will not send it again.";

export const RESERVED_NEXT =
  "Nothing was changed. Use another voice channel, or end or cancel that event first.";

export const RENAME_REMEDY = "Rename the voice channel by hand.";

const eventButton = (
  of: EventControl,
  eventId: number,
  label: string,
  style: ButtonStyle.Primary | ButtonStyle.Success | ButtonStyle.Danger,
  disabled = false,
): APIButtonComponent => ({
  type: ComponentType.Button,
  custom_id: of.id(eventId),
  label,
  style,
  disabled,
});

function controls(view: EventView): APIButtonComponent[] {
  if (view.state === "DRAFT") {
    return [
      eventButton(
        EVENT_CONTROLS.start,
        view.id,
        "Start Event",
        ButtonStyle.Success,
      ),
      eventButton(
        EVENT_CONTROLS.cancel,
        view.id,
        "Cancel Event",
        ButtonStyle.Danger,
      ),
    ];
  }
  if (view.state === "ACTIVE") {
    const sent = view.eventPingSentAt !== null;
    return [
      eventButton(EVENT_CONTROLS.end, view.id, "End Event", ButtonStyle.Danger),
      eventButton(
        EVENT_CONTROLS.ping,
        view.id,
        "Event Ping",
        ButtonStyle.Primary,
        sent,
      ),
    ];
  }
  return [];
}

export const summaryFooter = (eventId: number) =>
  `Event session ID: ${eventId}`;

const FIELD_MAX = 1024;

function channelList(mentions: readonly string[]): string {
  if (mentions.length === 0) return "No channels configured";
  for (let shown = mentions.length; shown > 0; shown--) {
    const rest = mentions.length - shown;
    const lines = mentions.slice(0, shown);
    if (rest > 0) lines.push(`and ${rest} more`);
    const text = lines.join("\n");
    if (text.length <= FIELD_MAX) return text;
  }
  return `${mentions.length} channels`;
}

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
            value: channelList(tracked),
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

export const threadFailed = (channelId: string): Refusal => [
  `Not started: I could not set up the event thread, so I cancelled the draft and <#${channelId}> is free again.`,
  "Run `/event setup` again; if it fails the same way, ask staff to check my permissions in the tracking channel.",
];

export const setupFailedNote = (reason: string, ref: string): string =>
  `Setup failed: ${reason}. The draft was cancelled. Details: ${ref}`;

export const setupFailedKept = (state: EventState): Refusal => [
  `I could not set up the event thread. The event is now ${stateLabel(state)}, so I left it as it is.`,
  nextFor(state),
];

export const STILL_SETTING_UP: Refusal = [
  "This draft is still being set up.",
  "Try again once its thread appears, or cancel the draft.",
];

export const noLongerIn = (expected: EventState, state: EventState) =>
  new UserError(
    `This event is ${stateLabel(state)} now, not ${stateLabel(expected)}, so nothing was changed.`,
    nextFor(state),
  );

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
  channelId: string,
): UserError {
  if (found === undefined) return eventNotFound();
  if (found.state !== "ACTIVE") {
    return new UserError(
      `This event is ${stateLabel(found.state)} now, not Active, so no Event Ping was sent.`,
      nextFor(found.state),
    );
  }
  if (found.sentAt !== null) {
    return new UserError(
      "This event's Event Ping was already sent or is being sent, so another one is blocked.",
      `Check <#${channelId}> and the reply to the first press.`,
    );
  }
  return new UserError(
    "This event no longer has a Main voice channel to invite people to, so no Event Ping was sent.",
    "Ping the role by hand if you still need to.",
  );
}

const PING_NEXT: Readonly<Record<string, string>> = {
  permission: "Once staff give me permission there, press Event Ping again.",
  unknown_channel:
    "Ask staff to set a ping channel that exists, then press Event Ping again.",
  rate_limited: "Try again in a minute.",
  unavailable: "Try again in a minute.",
};

export function pingNotSent(
  kind: string | undefined,
  reason: string,
  channelId: string,
): UserError {
  const why =
    kind === "permission"
      ? `I cannot post in <#${channelId}>.`
      : kind === "unknown_channel"
        ? `the ping channel <#${channelId}> no longer exists.`
        : reason;
  return new UserError(
    `Event Ping was not sent: ${why} Nothing was sent.`,
    (kind === undefined ? undefined : PING_NEXT[kind]) ??
      "Press Event Ping again; if it fails the same way, ask staff to check `/staff actions list`.",
  );
}

export const PING_MISSING =
  "was not confirmed by Discord and is not in the ping channel; retry is allowed";

export const pingMissing = (channelId: string): Refusal => [
  `Event Ping was not sent: Discord did not confirm it, and it is not in <#${channelId}>.`,
  "Event Ping works again. Press it to try again.",
];

export const pingUnconfirmed = (channelId: string): Refusal => [
  "Ping not confirmed: Discord did not confirm that the Event Ping was sent.",
  `Check <#${channelId}>. I could not check it there, so the button stays disabled to avoid a second ping; if the ping is missing, ping the role there by hand.`,
];

export const summaryRemedy = (eventId: number) =>
  `Fix the cause above, then ask staff to run \`/staff event resync event:${eventId}\`. While the event is Draft or Active it updates both summaries; after that, only the one in the thread.`;

export const resyncRemedy = (eventId: number) =>
  `Fix the cause above, then ask staff to run \`/staff event resync event:${eventId}\` to post it again.`;
