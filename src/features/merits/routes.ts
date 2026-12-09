import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError, type Refusal } from "../../actions/errors.ts";
import type { App } from "../../app.ts";
import type { Actor } from "../../discord/interactions.ts";
import { choiceName } from "../../discord/message-parts.ts";
import type { Message } from "../../discord/port.ts";
import { STALE_CONTROL } from "../../discord/replies.ts";
import {
  autocomplete,
  button,
  command,
  group,
  type Route,
} from "../../discord/routes.ts";
import { giveMerit } from "./actions.ts";
import { baseNicknameFor } from "../members/policy.ts";
import { progressFor } from "../rank/policy.ts";
import {
  AWARDS_PER_PAGE,
  daysAgoLabel,
  eventLinkSince,
  historyPage,
  mayReadHistory,
  pageCount,
  pageRequest,
  signed,
} from "./policy.ts";
import {
  manualTypes,
  meritHistory,
  meritSummary,
  recentEvents,
} from "./store.ts";
import { historyView } from "./view.ts";

const NOT_FOUND: Refusal = [
  "Selected user was not found.",
  "Pick a member who is in this server.",
];

async function authorisedName(
  app: App,
  actor: Actor,
  targetUserId: string,
): Promise<string> {
  const staff = app.divisions.capabilities(actor.roleIds).staff;
  if (!mayReadHistory({ userId: actor.userId, staff }, targetUserId)) {
    throw new UserError(
      "Only staff can list merits for another user.",
      "Run `/merits` without `member` to see your own.",
    );
  }
  if (targetUserId === actor.userId) return baseNicknameFor(actor);
  const member = await app.discord.getMember(targetUserId);
  if (member === null || member.isBot) throw new UserError(...NOT_FOUND);
  return baseNicknameFor(member);
}

async function history(
  app: App,
  actor: Actor,
  targetUserId: string,
  requestedPage: number,
): Promise<Message> {
  const name = await authorisedName(app, actor, targetUserId);
  const summary = await meritSummary(app.db, targetUserId);
  const pages = pageCount(summary.awards);
  const page = historyPage(requestedPage, pages);
  const entries =
    summary.awards === 0
      ? []
      : await meritHistory(app.db, targetUserId, {
          offset: (page - 1) * AWARDS_PER_PAGE,
          limit: AWARDS_PER_PAGE,
        });
  return historyView({
    targetUserId,
    name,
    summary,
    entries,
    page,
    pages,
    progress: progressFor(summary.total),
    emojis: app.config.badges.emojiIds,
  });
}

const merits = command({
  name: "merits",
  description: "List merit awards for yourself or another member (staff only)",
  options: [
    {
      type: ApplicationCommandOptionType.User,
      name: "member",
      description: "Member to list merits for (staff only)",
      required: false,
    },
  ],
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const requested = ix.options["member"];
    const target = typeof requested === "string" ? requested : ix.actor.userId;
    await ix.deferReply({ ephemeral: true });
    await app.discord.editReply(
      ix.token,
      await history(app, ix.actor, target, 1),
    );
  },
});

const page = button({
  id: "merits:page",
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const request = pageRequest(ix.args);
    if (request === null) throw new UserError(...STALE_CONTROL);
    await ix.deferUpdate();
    await app.discord.editReply(
      ix.token,
      await history(app, ix.actor, request.targetUserId, request.page),
    );
  },
});

const staffMerits = group({ name: "staff merits", description: "Merit tools" });

const GIVE = "staff merits give";

const give = command({
  name: GIVE,
  description: "Give a merit award to a member",
  options: [
    {
      type: ApplicationCommandOptionType.User,
      name: "member",
      description: "Member to give the award to",
      required: true,
    },
    {
      type: ApplicationCommandOptionType.String,
      name: "type",
      description: "Merit type to give",
      required: true,
      autocomplete: true,
    },
    {
      type: ApplicationCommandOptionType.String,
      name: "reason",
      description: "Optional reason for this award",
      required: false,
      min_length: 1,
      max_length: 100,
    },
    {
      type: ApplicationCommandOptionType.Integer,
      name: "event",
      description: "Optional event from the last 5 days to link this award to",
      required: false,
      autocomplete: true,
    },
  ],
  requires: "staff",
  kind: "action",
  action: giveMerit,
  reply: "ephemeral",
});

const giveType = autocomplete({
  command: GIVE,
  option: "type",
  requires: "staff",
  run: async (ix, app) =>
    (await manualTypes(app.db, ix.focused.value)).map((type) => ({
      name: choiceName(`${type.name} (${signed(type.meritAmount)} merits)`),
      value: type.code,
    })),
});

const giveEvent = autocomplete({
  command: GIVE,
  option: "event",
  requires: "staff",
  run: async (ix, app) => {
    const now = app.clock.now();
    const events = await recentEvents(
      app.db,
      eventLinkSince(now),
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

export const meritRoutes: readonly Route[] = [
  merits,
  page,
  staffMerits,
  give,
  giveType,
  giveEvent,
];
