import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import {
  autocomplete,
  button,
  command,
  group,
  type Route,
} from "../../discord/routes.ts";
import { choiceName } from "../../discord/message-parts.ts";
import { daysAgoLabel } from "../merits/policy.ts";
import { MEDAL_CONTROLS } from "./controls.ts";
import { giveEventMedal, giveMedal, readEventPlan } from "./actions.ts";
import { MEDAL_PREFIX, MEDAL_REFUSALS, medalEventSince } from "./policy.ts";
import { medalEvents } from "./store.ts";
import { previewView } from "./view.ts";

const GIVE = "staff medals give";

const CHOICES = 25;

const give = command({
  name: GIVE,
  description:
    "Give a medal to a member, or to everyone with a merit for an event",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "medal",
      description: "Medal role to give",
      required: true,
      autocomplete: true,
      max_length: 100,
    },
    {
      type: ApplicationCommandOptionType.User,
      name: "member",
      description: "Member to give the medal to",
      required: false,
    },
    {
      type: ApplicationCommandOptionType.Integer,
      name: "event",
      description: "Event from the last 7 days",
      required: false,
      min_value: 0,
      autocomplete: true,
    },
  ],
  requires: "staff",
  kind: "choose",
  reply: "ephemeral",
  choose: (options) =>
    typeof options["member"] === "string" ? giveMedal : null,
  run: async (ix, app) => {
    const roleId = String(ix.options["medal"] ?? "");
    const eventId = ix.options["event"];
    if (typeof eventId !== "number")
      throw new UserError(...MEDAL_REFUSALS.target);
    await ix.deferReply({ ephemeral: true });
    const plan = await readEventPlan(app, roleId, eventId);
    await app.discord.editReply(ix.token, previewView(plan));
  },
});

const giveRole = autocomplete({
  command: GIVE,
  option: "medal",
  requires: "staff",
  run: async (ix, app) => {
    const query = ix.focused.value.trim().toLowerCase();
    return (await app.discord.listRoles())
      .filter((role) => role.name.startsWith(MEDAL_PREFIX))
      .filter((role) => role.name.toLowerCase().includes(query))
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .slice(0, CHOICES)
      .map((role) => ({ name: choiceName(role.name), value: role.id }));
  },
});

const giveEvent = autocomplete({
  command: GIVE,
  option: "event",
  requires: "staff",
  run: async (ix, app) => {
    const now = app.clock.now();
    const events = await medalEvents(
      app.db,
      medalEventSince(now),
      ix.focused.value,
    );
    return events.map((event) => ({
      name: choiceName(
        `${daysAgoLabel(event.createdAt, now)} | ${event.tierName} | ${event.name}`,
      ),
      value: event.id,
    }));
  },
});

export const medalRoutes: readonly Route[] = [
  group({ name: "staff medals", description: "Medal tools" }),
  give,
  giveRole,
  giveEvent,
  button({
    id: MEDAL_CONTROLS.confirm.route,
    requires: "staff",
    kind: "action",
    action: giveEventMedal,
  }),
];
