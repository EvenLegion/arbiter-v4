import { setupProblem } from "../../actions/setup.ts";
import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import { nicknameRemedy } from "../nicknames/view.ts";
import { defineAction } from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { NICKNAME_MAX_LENGTH, NicknameTooLong } from "../nicknames/policy.ts";
import { settleNickname } from "../nicknames/reconcile.ts";
import { settleDivisions } from "./actions.ts";
import { acceptedNickname, INITIATE } from "./policy.ts";
import { saveBaseNickname } from "./store.ts";

const ROLE_REASON = "Accepted into the org via /staff member accept";
const NICKNAME_REASON = "Staff org accept nickname sync";

export const acceptInput = z.object({
  member: z.string().regex(/^\d{17,20}$/),
  name: z.string().trim().min(1).max(NICKNAME_MAX_LENGTH),
});

export const acceptMember = defineAction({
  kind: "member.accept",
  input: acceptInput,
  async run(ctx, { member: userId, name }) {
    const initiate = await ctx.divisions.find((list) =>
      list.find((d) => d.code === INITIATE && d.discordRoleId !== null),
    );
    const divisions = ctx.divisions.list();
    const roleId = initiate?.discordRoleId ?? null;
    if (roleId === null) {
      throw setupProblem(ctx.incidents, {
        what: "the Initiate division has no Discord role",
        where:
          "Set `discordRoleId` on the row with code `INT` in the `Division` table; a minute later, staff run `/staff member accept` again.",
      });
    }
    const member = await ctx.discord.fetchMember(userId);
    if (member?.isBot === true) {
      throw new UserError(
        `<@${userId}> is a bot, so it cannot be accepted. Nothing was changed.`,
        "Pick a human member.",
      );
    }
    if (member === null) {
      throw new UserError(
        `<@${userId}> is not in this server, so I cannot accept them. Nothing was changed.`,
        "Check you picked the right member.",
      );
    }
    const nickname = acceptedNickname(name, divisions, member.roleIds);
    await ctx.commit(
      "save",
      async (tx) => {
        const saved = await saveBaseNickname(tx, member, name);
        if (saved.merged) {
          throw new UserError(
            `<@${userId}> is a replaced account, so it was not accepted.`,
            "Accept the account that replaced it instead.",
          );
        }
      },
      { label: "Base nickname saved" },
    );
    await ctx.step(
      "role",
      async () => {
        if (member.roleIds.includes(roleId)) return;
        await ctx.discord.addRole(userId, roleId, ROLE_REASON);
      },
      { label: "Initiate role" },
    );
    const settled = await settleDivisions(ctx, userId);
    if (settled.kind !== "settled") {
      return `Saved **${name}** as <@${userId}>'s base nickname and added the Initiate role, but they are no longer in the server, so their nickname was not set.`;
    }
    await ctx.step(
      "nickname",
      async () => {
        try {
          const options = { includeStaff: true, reason: NICKNAME_REASON };
          return await settleNickname(ctx, userId, options, settled.member);
        } catch (error) {
          if (!(error instanceof NicknameTooLong)) throw error;
          throw new DiscordError("invalid", error.message, { cause: error });
        }
      },
      {
        label: "Discord nickname",
        required: false,
        remedy: nicknameRemedy(userId, true),
      },
    );
    return `Accepted <@${userId}> into the org as **${nickname}**.`;
  },
});
