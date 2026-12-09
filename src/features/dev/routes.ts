import { ApplicationCommandOptionType } from "discord-api-types/v10";
import { command, group, type Route } from "../../discord/routes.ts";
import { planBadges } from "../badges/policy.ts";
import { meritTotals } from "../merits/store.ts";
import { planSync } from "../nicknames/policy.ts";
import { syncUsers } from "../nicknames/store.ts";
import {
  readTransformPlan,
  syncMembers,
  transformNicknames,
} from "./actions.ts";
import { projectMembers, TRANSFORMS, type Transform } from "./policy.ts";
import { membersPreview, transformPreview } from "./view.ts";

const applyOption = {
  type: ApplicationCommandOptionType.Boolean,
  name: "apply",
  description: "Apply the changes (default: preview only)",
  required: false,
} as const;

const membersSync = command({
  name: "dev members sync",
  description:
    "Preview or apply users, divisions, nicknames and badges for every member",
  options: [applyOption],
  requires: "staff",
  kind: "choose",
  reply: "ephemeral",
  choose: (options) => (options["apply"] === true ? syncMembers : null),
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    await app.divisions.load();
    const configured = app.config.badges.roleIds.size > 0;
    const [members, stored, totals] = await Promise.all([
      app.discord.listMembers(),
      syncUsers(app.db),
      configured ? meritTotals(app.db) : new Map<string, number>(),
    ]);
    const projected = projectMembers(app.divisions.list(), members, stored);
    const inServer = new Map(members.map((m) => [m.userId, m]));
    const nicknames = planSync(
      projected.map((p) => p.user),
      projected.flatMap(({ user }) => {
        const member = inServer.get(user.userId);
        if (member === undefined) return [];
        const { staff } = app.divisions.capabilities(member.roleIds);
        return [{ ...member, isStaff: staff }];
      }),
      { includeStaff: false },
    );
    const replaced = new Set(
      stored.filter((u) => u.replaced).map((u) => u.userId),
    );
    const badges = configured
      ? planBadges(app.config.badges, members, totals, replaced)
      : null;
    const bots = members.filter((m) => m.isBot).length;
    await app.discord.editReply(
      ix.token,
      membersPreview({ members: projected, bots, nicknames, badges }),
    );
  },
});

const isTransform = (value: unknown): value is Transform =>
  TRANSFORMS.some((transform) => transform === value);

const transform = command({
  name: "dev nickname transform",
  description: "Preview or apply a nickname transform for every member, or one",
  options: [
    {
      type: ApplicationCommandOptionType.String,
      name: "action",
      description:
        "strip-prefix, strip-suffix (rank symbol) or reset (to the stored name)",
      required: true,
      choices: TRANSFORMS.map((value) => ({ name: value, value })),
    },
    {
      type: ApplicationCommandOptionType.User,
      name: "member",
      description: "Only this member",
      required: false,
    },
    applyOption,
  ],
  requires: "staff",
  kind: "choose",
  reply: "ephemeral",
  choose: (options) => (options["apply"] === true ? transformNicknames : null),
  run: async (ix, app) => {
    await ix.deferReply({ ephemeral: true });
    const action = ix.options["action"];
    if (!isTransform(action))
      throw new Error(`Unknown transform ${String(action)}`);
    const member = ix.options["member"];
    const single = typeof member === "string";
    const rows = await readTransformPlan(app, {
      transform: action,
      ...(single ? { member } : {}),
    });
    await app.discord.editReply(
      ix.token,
      transformPreview({ transform: action, rows, single }),
    );
  },
});

export const devRoutes: readonly Route[] = [
  group({ name: "dev", description: "Development tools (dev guild only)" }),
  group({ name: "dev members", description: "Member tools" }),
  membersSync,
  group({ name: "dev nickname", description: "Nickname tools" }),
  transform,
];
