import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { EVENT_TIERS, MERIT_TYPES } from "../../../db/seed/reference.ts";
import { button, command, group, type Route } from "../../discord/routes.ts";
import { merits } from "../rank/view.ts";
import { eventCancel, eventSetup } from "./actions.ts";
import { EXPECTED_DURATIONS } from "./policy.ts";

const tierChoices = EVENT_TIERS.map((tier) => {
  const type = MERIT_TYPES.find((t) => t.code === tier.meritTypeCode);
  const amount = merits(type?.meritAmount ?? 0);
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
  id: "events:cancel",
  requires: "eventOperator",
  kind: "action",
  action: eventCancel,
});

export const eventRoutes: readonly Route[] = [eventGroup, setup, cancel];

export const eventActions = [eventSetup, eventCancel];
