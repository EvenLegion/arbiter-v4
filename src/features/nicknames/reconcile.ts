import type { App } from "../../app.ts";
import { UserError } from "../../actions/errors.ts";
import { settle, SETTLE_ROUNDS } from "../../actions/reconcile.ts";
import type { Member } from "../../discord/port.ts";
import { planNickname, type NicknamePlan } from "./policy.ts";
import { nicknameInputs } from "./store.ts";

export type NicknameOutcome = NicknamePlan | { readonly kind: "missing" };

export async function reconcileNickname(
  app: Pick<App, "db" | "discord" | "divisions">,
  userId: string,
  options: { includeStaff: boolean; reason: string },
  read?: Member,
): Promise<NicknameOutcome> {
  const member = read ?? (await app.discord.fetchMember(userId));
  if (member === null) return { kind: "missing" };
  const inputs = await nicknameInputs(app.db, userId);
  if (inputs === undefined) {
    throw new UserError(
      `<@${userId}> has no stored base nickname, so their nickname was not changed.`,
      "Set one with `/staff nickname set`.",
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

export async function settleNickname(
  app: Parameters<typeof reconcileNickname>[0],
  userId: string,
  options: { includeStaff: boolean; reason: string },
  first?: Member,
): Promise<NicknameOutcome> {
  let set: NicknameOutcome | undefined;
  let last: NicknameOutcome | undefined;
  await settle(
    [userId],
    async (pending, round) => {
      const read = round === 0 ? first : undefined;
      last = await reconcileNickname(app, userId, options, read);
      if (last.kind !== "set") return [];
      set = last;
      return pending;
    },
    () => `Nickname of ${userId} still changed after ${SETTLE_ROUNDS} rounds`,
  );
  if (last === undefined) {
    throw new Error(`Nickname of ${userId} settled without a round`);
  }
  return set !== undefined && last.kind === "unchanged" ? set : last;
}
