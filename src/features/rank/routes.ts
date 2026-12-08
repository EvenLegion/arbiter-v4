import { button, command, type Route } from "../../discord/routes.ts";
import { meritTotals } from "../merits/store.ts";
import { ladderPage, progressFor, rankCounts } from "./policy.ts";
import { ladderView, rankView } from "./view.ts";

const rank = command({
  name: "rank",
  description: "Your rank and progress to the next one",
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const { userId, nickname, globalName, username } = ix.actor;
    const totals = await meritTotals(app.db, [userId]);
    const total = totals.get(userId) ?? 0;
    await ix.reply({
      ...rankView({
        name: nickname ?? globalName ?? username,
        total,
        progress: progressFor(total),
        emojis: app.config.badges.emojiIds,
      }),
      ephemeral: true,
    });
  },
});

const browseRanks = button({
  id: "rank:browse",
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const [members, totals] = await Promise.all([
      app.discord.listMembers(),
      meritTotals(app.db),
    ]);
    const humans = members.filter((m) => !m.isBot).map((m) => m.userId);
    await ix.update(
      ladderView({
        page: ladderPage(Number(ix.args[0] ?? 1)),
        counts: rankCounts(humans, totals),
        emojis: app.config.badges.emojiIds,
      }),
    );
  },
});

export const rankRoutes: readonly Route[] = [rank, browseRanks];
