import { z } from "zod";
import { UserError } from "../../actions/errors.ts";
import {
  defineAction,
  type ActionContext,
  type Services,
} from "../../actions/steps.ts";
import { DiscordError } from "../../discord/port.ts";
import { CONFIRM_BATCH, confirmBatches } from "../badges/reconcile.ts";
import { meritRecipients } from "../review/store.ts";
import {
  checkSingle,
  eventMedalRefusal,
  MEDAL_REFUSALS,
  medalEventSince,
  medalRecipients,
  medalRole,
} from "./policy.ts";
import { medalEvent, singleEligibility } from "./store.ts";
import {
  alreadyHas,
  givenMany,
  givenOne,
  medalDm,
  medalReason,
  nothingToGive,
  MEDAL_CONFIRM_REMEDY,
  MEDAL_ROLE_REMEDY,
} from "./view.ts";

type Reader = Pick<Services, "db" | "discord" | "clock">;

const snowflake = z.string().regex(/^\d{17,20}$/);

const item = (userId: string) => ({ key: userId, label: `<@${userId}>` });

async function readRole(app: Pick<Services, "discord">, roleId: string) {
  const role = medalRole(await app.discord.listRoles(), roleId);
  if (!role.ok) throw new UserError(role.refusal);
  return role;
}

export async function readEventPlan(
  app: Reader,
  roleId: string,
  eventId: number,
) {
  const [role, found] = await Promise.all([
    readRole(app, roleId),
    medalEvent(app.db, eventId, medalEventSince(app.clock.now())),
  ]);
  if (found === undefined) throw new UserError(MEDAL_REFUSALS.event);
  const refusal = eventMedalRefusal(found.state);
  if (refusal !== null) throw new UserError(refusal);
  const [meritIds, members] = await Promise.all([
    meritRecipients(app.db, eventId),
    app.discord.listMembers(),
  ]);
  return {
    role: { id: role.id, name: role.name },
    event: { id: found.id, name: found.name },
    recipients: medalRecipients(meritIds, members, role.id),
  };
}

const checked = z.object({
  has: z.boolean(),
  roleName: z.string(),
  eventName: z.string().nullable(),
});

export const giveMedal = defineAction({
  kind: "medal.give",
  input: z.object({
    medal: z.string().max(100),
    member: snowflake,
    event: z.number().int().positive().optional(),
  }),
  async run(ctx, input) {
    const [roles, member] = await Promise.all([
      ctx.discord.listRoles(),
      ctx.discord.fetchMember(input.member),
    ]);
    const check = await ctx.commit(
      "check",
      async (tx) => {
        const role = medalRole(roles, input.medal);
        if (!role.ok) throw new UserError(role.refusal);
        const eventId = input.event ?? null;
        const since = medalEventSince(ctx.clock.now());
        const found =
          eventId === null ? null : await medalEvent(tx, eventId, since);
        if (found === undefined) throw new UserError(MEDAL_REFUSALS.event);
        const eligible = await singleEligibility(tx, {
          discordUserId: input.member,
          eventId,
        });
        const result = checkSingle({
          memberId: input.member,
          roleId: role.id,
          roleName: role.name,
          event: found,
          ...eligible,
          member,
        });
        if (result.kind === "refused") throw new UserError(result.refusal);
        const eventName = found?.name ?? null;
        return { has: result.kind === "has", roleName: role.name, eventName };
      },
      { label: "Check", result: checked },
    );
    const { roleName, eventName } = check;
    if (check.has) return alreadyHas(roleName, input.member);
    const reason = medalReason(roleName, eventName);
    await ctx.step(
      "role",
      () => ctx.discord.addRole(input.member, input.medal, reason),
      { label: "Medal role", remedy: MEDAL_ROLE_REMEDY },
    );
    await ctx.step(
      "dm",
      () =>
        ctx.discord.sendDm(input.member, medalDm(roleName, eventName), {
          nonce: `${ctx.action.id}:dm`,
        }),
      { label: "DM", mode: "once", required: false },
    );
    return givenOne(roleName, input.member);
  },
});

export const SETTLE_ROUNDS = 3;

async function settleRole(
  ctx: ActionContext,
  userIds: readonly string[],
  roleId: string,
  reason: string,
): Promise<void> {
  let pending = userIds;
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const members = await Promise.all(
      pending.map((userId) => ctx.discord.fetchMember(userId)),
    );
    const missing = members.flatMap((member) =>
      member === null || member.roleIds.includes(roleId) ? [] : [member.userId],
    );
    if (missing.length === 0) return;
    for (const userId of missing) {
      await ctx.discord.addRole(userId, roleId, reason);
    }
    pending = missing;
  }
  throw new DiscordError(
    "unavailable",
    `${pending.length} members still lack the medal role after ${SETTLE_ROUNDS} rounds`,
  );
}

const planned = z.object({
  roleName: z.string(),
  eventName: z.string(),
  members: z.array(z.object({ key: z.string(), label: z.string() })),
});

export const giveEventMedal = defineAction({
  kind: "medal.give-event",
  input: z.object({
    args: z.tuple([snowflake, z.string().regex(/^\d+$/)]),
    messageId: z.string(),
  }),
  bulk: true,
  singletonKey: ({ args: [roleId] }) => `medal:${roleId}`,
  async run(ctx, { args: [roleId, rawEventId] }) {
    const plan = await ctx.step(
      "plan",
      async () => {
        const read = await readEventPlan(ctx, roleId, Number(rawEventId));
        return {
          roleName: read.role.name,
          eventName: read.event.name,
          members: read.recipients.give.map(item),
        };
      },
      { label: "Plan", result: planned },
    );
    const { roleName, eventName, members } = plan;
    if (members.length === 0) return nothingToGive(roleName, eventName);
    const reason = medalReason(roleName, eventName);
    const added = await ctx.forEachItem(
      "roles",
      members,
      (member) => ctx.discord.addRole(member.key, roleId, reason),
      { label: "Medal roles", remedy: MEDAL_ROLE_REMEDY },
    );
    const failed = new Set(added.problems.map((problem) => problem.key));
    const changed = members.flatMap((member) =>
      failed.has(member.key) ? [] : [member.key],
    );
    if (changed.length === 0) return givenMany(roleName, eventName, 0);
    const batches = confirmBatches(changed);
    const confirmed = await ctx.forEachItem(
      "confirm",
      batches,
      (batch) => settleRole(ctx, batch.userIds, roleId, reason),
      {
        label: `Confirm (batches of ${CONFIRM_BATCH})`,
        required: false,
        remedy: MEDAL_CONFIRM_REMEDY,
      },
    );
    const unconfirmed = new Set(
      confirmed.problems.map((problem) => problem.key),
    );
    const notify = batches.flatMap((batch) =>
      unconfirmed.has(batch.key) ? [] : batch.userIds.map(item),
    );
    if (notify.length > 0) {
      await ctx.forEachItem(
        "dms",
        notify,
        async (member) => {
          if ((await ctx.discord.getMember(member.key)) === null) {
            throw new DiscordError("unknown_member");
          }
          await ctx.discord.sendDm(member.key, medalDm(roleName, eventName), {
            nonce: `${ctx.action.id}:${BigInt(member.key).toString(36)}`,
          });
        },
        { label: "DMs", mode: "once", required: false },
      );
    }
    return givenMany(roleName, eventName, changed.length);
  },
});

export const medalActions = [giveMedal, giveEventMedal];
