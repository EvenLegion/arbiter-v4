import type { App } from "../../app.ts";
import { UserError } from "../../actions/errors.ts";
import { planNickname, type NicknamePlan } from "./policy.ts";
import { nicknameInputs } from "./store.ts";

export type NicknameOutcome = NicknamePlan | { readonly kind: "missing" };

export async function reconcileNickname(
  app: Pick<App, "db" | "discord" | "divisions">,
  userId: string,
  options: { includeStaff: boolean; reason: string },
): Promise<NicknameOutcome> {
  const member = await app.discord.getMember(userId);
  if (member === null) return { kind: "missing" };
  const inputs = await nicknameInputs(app.db, userId);
  if (inputs === undefined) {
    throw new UserError(
      `<@${userId}> has no stored base nickname, so their nickname was not changed.`,
    );
  }
  const plan = planNickname(
    {
      isOwner: member.isOwner,
      isStaff: app.divisions.capabilities(member.roleIds).staff,
      nickname: member.nickname,
      ...inputs,
    },
    { includeStaff: options.includeStaff },
  );
  if (plan.kind === "set") {
    await app.discord.setNickname(userId, plan.nickname, options.reason);
  }
  return plan;
}
