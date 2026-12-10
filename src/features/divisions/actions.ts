import { setupProblem } from "../../actions/setup.ts";
import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { defineAction, type ActionContext } from "../../actions/steps.ts";
import type { Member } from "../../discord/port.ts";
import { STALE_CONTROL } from "../../discord/replies.ts";
import { nicknameStep, settleDivisions } from "../members/actions.ts";
import { ensureUsers, isMergedAccount } from "../members/store.ts";
import {
  findDivision,
  grantsCapability,
  planSelection,
  selectableDivisions,
  type RoleEdit,
} from "./policy.ts";
import { DIVISION_CONTROLS } from "./controls.ts";
import { setMembership } from "./store.ts";
import { syncMemberships } from "./sync.ts";
import { divisionsSynced, nicknameLine, selectorView } from "./view.ts";

const snowflake = z.string().regex(/^\d{17,20}$/);

const legionnaireRole = (ctx: ActionContext) =>
  ctx.divisions.list().find((d) => d.kind === "LEGIONNAIRE")?.discordRoleId ??
  null;

const replaced = (userId: string) =>
  `<@${userId}> is a replaced account, so its divisions were left alone.`;

export const postSelector = defineAction({
  kind: "division.post-selector",
  input: z.object({ channel: snowflake }),
  async run(ctx, { channel }) {
    const divisions =
      (await ctx.divisions.find((list) => {
        const selectable = selectableDivisions(list);
        return selectable.length === 0 ? undefined : selectable;
      })) ?? [];
    if (divisions.length === 0) {
      throw setupProblem(ctx.incidents, {
        what: "no Navy, Marines or Support division has a Discord role",
        where:
          "Set `discordRoleId` on those rows of the `Division` table; a minute later, staff post the division selector again.",
      });
    }
    const message = selectorView({
      divisions,
      legionnaireRoleId: legionnaireRole(ctx),
    });
    await ctx.step(
      "post",
      () =>
        ctx.discord.sendMessage(channel, message, {
          nonce: `${ctx.action.id}:selector`,
        }),
      { label: "Selector message", mode: "once" },
    );
    return `Division selection message posted in <#${channel}>.`;
  },
});

const SELECTION_REASONS = {
  add: (name: string) => `Joined ${name} division via button selection`,
  remove: "Replacing selectable division role via button selection",
  leave: "Left division via button selection",
};

async function editRoles(
  ctx: ActionContext,
  userId: string,
  edits: readonly RoleEdit[],
  reason: (edit: RoleEdit) => string,
): Promise<void> {
  for (const [index, edit] of edits.entries()) {
    const { roleId } = edit;
    await ctx.step(
      `${edit.edit}:${roleId}`,
      () =>
        edit.edit === "add"
          ? ctx.discord.addRole(userId, roleId, reason(edit))
          : ctx.discord.removeRole(userId, roleId, reason(edit)),
      {
        label:
          edit.edit === "add"
            ? `Division role <@&${roleId}> added`
            : `Division role <@&${roleId}> removed`,
        required: index === 0,
        remedy: "Do it again; I only change what is still missing.",
      },
    );
  }
}

const plannedSelection = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  z.object({ kind: z.literal("already"), name: z.string() }),
  z.object({
    kind: z.enum(["joined", "left"]),
    name: z.string(),
    edits: z
      .array(z.object({ edit: z.enum(["add", "remove"]), roleId: z.string() }))
      .readonly(),
  }),
]);

export const selectDivision = defineAction({
  kind: "division.select",
  input: z.object({ args: DIVISION_CONTROLS.select.args }),
  reportsSuccess: true,
  async run(ctx, { args: [target] }) {
    const userId = ctx.action.actorDiscordUserId;
    const member =
      userId === null ? null : await ctx.discord.fetchMember(userId);
    if (userId === null || member === null) {
      throw new UserError(
        "I could not find you in this server. Nothing was changed.",
        "If you just joined, wait a minute and press the button again.",
      );
    }
    const fresh = planSelection(ctx.divisions.list(), member.roleIds, target);
    if (fresh.kind === "refused") {
      const role = legionnaireRole(ctx);
      const who = role === null ? "Legionnaires" : `<@&${role}> members`;
      throw new UserError(
        `Only ${who} can select a division. Nothing was changed.`,
        "Nothing more to do.",
      );
    }
    if (fresh.kind === "unknown") throw new UserError(...STALE_CONTROL);
    const plan = await ctx.commit("plan", async () => fresh, {
      label: "Selection",
      result: plannedSelection,
    });
    if (plan.kind === "none") {
      return "You are not currently a member of any division.";
    }
    if (plan.kind === "already") {
      return `You are already a member of the ${plan.name} division.`;
    }
    const joined = plan.kind === "joined";
    await editRoles(ctx, userId, plan.edits, (edit) => {
      if (edit.edit === "add") return SELECTION_REASONS.add(plan.name);
      return joined ? SELECTION_REASONS.remove : SELECTION_REASONS.leave;
    });
    const headline = joined
      ? `You have joined the ${plan.name} division.`
      : "Removed your division membership.";
    const settled = await settleDivisions(ctx, userId);
    if (settled.kind !== "settled") return headline;
    const reason = "Division selection nickname sync";
    const { tooLong } = await nicknameStep(
      ctx,
      userId,
      { includeStaff: false, reason, byMember: true },
      settled.member,
    );
    return tooLong === undefined ? headline : `${headline} ${tooLong}`;
  },
});

const membershipInput = z.object({
  member: snowflake,
  division: z.string().max(100),
  sync_nickname: z.boolean().optional(),
});

type MembershipInput = z.output<typeof membershipInput>;

const saved = z.object({ merged: z.boolean(), changed: z.boolean() });

async function changeMembership(
  ctx: ActionContext,
  add: boolean,
  input: MembershipInput,
): Promise<string> {
  const userId = input.member;
  const division = await ctx.divisions.find((list) =>
    findDivision(list, input.division),
  );
  const divisions = ctx.divisions.list();
  if (division === undefined) {
    throw new UserError(
      "I could not find that division. Nothing was changed.",
      "Pick a division from the list.",
    );
  }
  if (add && grantsCapability(division, divisions)) {
    throw new UserError(
      `**${division.name}** grants staff or event rights, so it cannot be added with this command. Nothing was changed.`,
      division.discordRoleId === null
        ? "It has no Discord role in my setup; tell the bot's owner."
        : "Give its role in Discord instead.",
    );
  }
  const snapshot = await ctx.discord.fetchMember(userId);
  if (snapshot === null) {
    throw new UserError(
      `<@${userId}> is not in this server, so nothing was changed.`,
      "Check you picked the right member.",
    );
  }
  const roleId = division.discordRoleId;
  let changed: boolean;
  let first: Member | undefined;
  if (roleId === null) {
    const result = await ctx.commit(
      "membership",
      async (tx) => {
        const [row] = await ensureUsers(tx, [snapshot]);
        if (row === undefined) throw new Error(`No user row for ${userId}`);
        if (row.merged) return { merged: true, changed: false };
        const membership = { userId: row.id, divisionId: division.id };
        return {
          merged: false,
          changed: await setMembership(tx, membership, add),
        };
      },
      { label: "Division membership", result: saved },
    );
    if (result.merged) return replaced(userId);
    changed = result.changed;
    first = snapshot;
  } else {
    if (await isMergedAccount(ctx.db, userId)) return replaced(userId);
    changed = await ctx.commit(
      "planned",
      async () => snapshot.roleIds.includes(roleId) !== add,
      { label: "Role change planned", result: z.boolean() },
    );
    if (changed) {
      const reason = `Staff division membership ${add ? "add" : "remove"}`;
      await editRoles(
        ctx,
        userId,
        [{ edit: add ? "add" : "remove", roleId }],
        () => reason,
      );
    }
    const settled = await settleDivisions(ctx, userId);
    if (settled.kind === "merged") return replaced(userId);
    if (settled.kind === "left") {
      return `<@${userId}> left the server before their divisions were reconciled.`;
    }
    first = settled.member;
  }
  const headline = changed
    ? `${add ? "Added" : "Removed"} **${division.name}** ${add ? "to" : "from"} <@${userId}>.`
    : `<@${userId}> ${add ? "already had" : "did not have"} **${division.name}**, so it was not ${add ? "added" : "removed"}.`;
  const sync = input.sync_nickname ?? true;
  const nickname = sync
    ? await nicknameStep(
        ctx,
        userId,
        {
          includeStaff: true,
          reason: `Staff division membership ${add ? "add" : "remove"} sync`,
        },
        first,
      )
    : {};
  const line = nicknameLine(sync, nickname.outcome, nickname.tooLong);
  return line === undefined ? headline : `${headline} ${line}`;
}

export const addDivision = defineAction({
  kind: "division.add",
  input: membershipInput,
  run: (ctx, input) => changeMembership(ctx, true, input),
});

export const removeDivision = defineAction({
  kind: "division.remove",
  input: membershipInput,
  run: (ctx, input) => changeMembership(ctx, false, input),
});

export const syncDivisions = defineAction({
  kind: "division.sync",
  input: z.object({}),
  bulk: true,
  singletonKey: () => "division-sync",
  run: async (ctx) => divisionsSynced(await syncMemberships(ctx)),
});

export const divisionActions = [
  postSelector,
  selectDivision,
  addDivision,
  removeDivision,
  syncDivisions,
];
