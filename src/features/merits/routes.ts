import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { UserError } from "../../actions/errors.ts";
import type { App } from "../../app.ts";
import type { Actor } from "../../discord/interactions.ts";
import type { Message } from "../../discord/port.ts";
import { NO_LONGER_ACTIVE } from "../../discord/replies.ts";
import { button, command, type Route } from "../../discord/routes.ts";
import { baseNicknameFor } from "../members/policy.ts";
import { progressFor } from "../rank/policy.ts";
import {
  AWARDS_PER_PAGE,
  historyPage,
  mayReadHistory,
  pageCount,
  pageRequest,
} from "./policy.ts";
import { meritHistory, meritSummary } from "./store.ts";
import { historyView } from "./view.ts";

const NOT_FOUND = "Selected user was not found.";

async function authorisedName(
  app: App,
  actor: Actor,
  targetUserId: string,
): Promise<string> {
  const staff = app.divisions.capabilities(actor.roleIds).staff;
  if (!mayReadHistory({ userId: actor.userId, staff }, targetUserId)) {
    throw new UserError("Only staff can list merits for another user.");
  }
  if (targetUserId === actor.userId) return baseNicknameFor(actor);
  const member = await app.discord.getMember(targetUserId);
  if (member === null || member.isBot) throw new UserError(NOT_FOUND);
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
    await ix.reply({
      ...(await history(app, ix.actor, target, 1)),
      ephemeral: true,
    });
  },
});

const page = button({
  id: "merits:page",
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const request = pageRequest(ix.args);
    if (request === null) throw new UserError(NO_LONGER_ACTIVE);
    await ix.update(
      await history(app, ix.actor, request.targetUserId, request.page),
    );
  },
});

export const meritRoutes: readonly Route[] = [merits, page];
