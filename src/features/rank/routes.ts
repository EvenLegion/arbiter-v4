import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { button, command, group, type Route } from "../../discord/routes.ts";
import { meritTotals } from "../merits/store.ts";
import {
  readMemberPlan,
  readPlan,
  readRoleIssues,
  reconcileAllBadges,
  reconcileMemberBadge,
} from "./actions.ts";
import { RANK_CONTROLS } from "./controls.ts";
import { progressFor, rankCounts } from "./policy.ts";
import { previewView } from "./reconcile-view.ts";
import { ladderView, rankView } from "./view.ts";

const rank = command({
  name: "rank",
  description: "Your rank and progress to the next one",
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    const { userId, nickname, globalName, username } = ix.actor;
    await ix.deferReply({ ephemeral: true });
    const totals = await meritTotals(app.db, [userId]);
    const total = totals.get(userId) ?? 0;
    await app.discord.editReply(
      ix.token,
      rankView({
        name: nickname ?? globalName ?? username,
        total,
        progress: progressFor(total),
        emojis: app.config.badges.emojiIds,
      }),
    );
  },
});

const browseRanks = button({
  id: RANK_CONTROLS.browse.route,
  requires: "member",
  kind: "read",
  run: async (ix, app) => {
    await ix.deferUpdate();
    const [members, totals] = await Promise.all([
      app.discord.listMembers(),
      meritTotals(app.db),
    ]);
    const humans = members.filter((m) => !m.isBot).map((m) => m.userId);
    await app.discord.editReply(
      ix.token,
      ladderView({
        page: RANK_CONTROLS.browse.read(ix.args)[0],
        counts: rankCounts(humans, totals),
        emojis: app.config.badges.emojiIds,
      }),
    );
  },
});

const staffRank = group({ name: "staff rank", description: "Rank tools" });

const sync = command({
  name: "staff rank sync",
  description: "Preview or apply badge roles for every member, or one member",
  options: [
    {
      type: ApplicationCommandOptionType.User,
      name: "member",
      description: "Only this member",
      required: false,
    },
    {
      type: ApplicationCommandOptionType.Boolean,
      name: "apply",
      description: "Apply the changes (default: preview only)",
      required: false,
    },
  ],
  requires: "staff",
  kind: "choose",
  reply: "ephemeral",
  choose: (options) => {
    if (options["apply"] !== true) return null;
    return typeof options["member"] === "string"
      ? reconcileMemberBadge
      : reconcileAllBadges;
  },
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    const member = ix.options["member"];
    const [plan, issues] = await Promise.all([
      typeof member === "string"
        ? readMemberPlan(app, member, false)
        : readPlan(app),
      readRoleIssues(app),
    ]);
    const roles = app.config.badges;
    await app.discord.editReply(ix.token, previewView({ plan, roles, issues }));
  },
});

export const rankRoutes: readonly Route[] = [
  rank,
  browseRanks,
  staffRank,
  sync,
];
