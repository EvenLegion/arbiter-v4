import { choiceName, plural } from "../../discord/message-parts.ts";
import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { EVENT_TIERS, MERIT_TYPES } from "../../../db/seed/reference.ts";
import {
  autocomplete,
  button,
  command,
  group,
  type Route,
} from "../../discord/routes.ts";
import { eventCancel, eventSetup, eventStart } from "./actions.ts";
import { eventAddChannel } from "./add-channel.ts";
import { liveEventChoices, reservedChannels } from "./channel-store.ts";
import { EVENT_CONTROLS } from "./controls.ts";
import { eventPing } from "./ping.ts";
import { channelChoices, EXPECTED_DURATIONS } from "./policy.ts";
import { stateLabel } from "./view.ts";

const tierChoices = EVENT_TIERS.map((tier) => {
  const type = MERIT_TYPES.find((t) => t.code === tier.meritTypeCode);
  const amount = plural(type?.meritAmount ?? 0, "merit");
  return {
    name: `${tier.name} ${tier.description} (${amount})`,
    value: tier.code,
  };
});

const eventGroup = group({ name: "event", description: "Event commands." });

const setup = command({
  name: "event setup",
  description: "Create an event draft for your current voice channel.",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "tier",
      description: "Event tier level.",
      required: true,
      choices: tierChoices,
    },
    {
      type: ApplicationCommandOptionType.String,
      name: "name",
      description: "Event name shown in tracking and review flows.",
      required: true,
      min_length: 3,
      max_length: 100,
    },
    {
      type: ApplicationCommandOptionType.Integer,
      name: "expected_duration",
      description:
        "Duration used to calculate 50% attendance threshold to determine automatic merit award.",
      required: true,
      choices: EXPECTED_DURATIONS.map(({ name, value }) => ({ name, value })),
    },
  ],
  requires: "eventOperator",
  kind: "action",
  action: eventSetup,
  reply: "ephemeral",
});

const cancel = button({
  id: EVENT_CONTROLS.cancel.route,
  requires: "eventOperator",
  kind: "action",
  action: eventCancel,
});

const ADD_CHANNEL = "event add-channel";

const addChannel = command({
  name: ADD_CHANNEL,
  description:
    "Add a voice channel as a sub channel to a draft or active event.",
  options: [
    {
      type: ApplicationCommandOptionType.Integer,
      name: "event",
      description: "Select a draft or active event.",
      required: true,
      autocomplete: true,
    },
    {
      type: ApplicationCommandOptionType.String,
      name: "channel",
      description:
        "Voice channel to add. If omitted, your current voice channel is used.",
      required: false,
      autocomplete: true,
    },
    {
      type: ApplicationCommandOptionType.String,
      name: "rename",
      description:
        "Name for the added voice channel, if not provided, channel can be renamed manually.",
      required: false,
      min_length: 1,
      max_length: 100,
    },
  ],
  requires: "eventOperator",
  kind: "action",
  action: eventAddChannel,
  reply: "ephemeral",
});

const addChannelEvent = autocomplete({
  command: ADD_CHANNEL,
  option: "event",
  requires: "eventOperator",
  run: async (ix, app) =>
    (await liveEventChoices(app.db, ix.focused.value)).map((event) => ({
      name: choiceName(
        `${event.tierName} | ${event.name} | ${stateLabel(event.state)}`,
      ),
      value: event.id,
    })),
});

const addChannelChannel = autocomplete({
  command: ADD_CHANNEL,
  option: "channel",
  requires: "eventOperator",
  run: async (ix, app) => {
    const [channels, reserved] = await Promise.all([
      app.discord.listVoiceChannels(),
      reservedChannels(app.db),
    ]);
    return channelChoices(channels, reserved, ix.focused.value);
  },
});

const start = button({
  id: EVENT_CONTROLS.start.route,
  requires: "eventOperator",
  kind: "action",
  action: eventStart,
});

const ping = button({
  id: EVENT_CONTROLS.ping.route,
  requires: "eventOperator",
  kind: "action",
  action: eventPing,
});

const staffEvent = group({ name: "staff event", description: "Event tools" });

export const eventRoutes: readonly Route[] = [
  eventGroup,
  setup,
  cancel,
  start,
  ping,
  addChannel,
  addChannelEvent,
  addChannelChannel,
  staffEvent,
];

export const eventActions = [
  eventSetup,
  eventCancel,
  eventStart,
  eventPing,
  eventAddChannel,
];
