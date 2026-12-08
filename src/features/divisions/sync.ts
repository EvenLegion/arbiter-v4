import { z } from "zod";
import type { ActionContext } from "../../actions/steps.ts";
import { reconcileDivisions } from "./reconcile.ts";

export const membershipSync = z.object({
  members: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  replaced: z.number().int(),
});

export type MembershipSync = z.infer<typeof membershipSync> & {
  readonly settled: boolean;
};

export const SYNC_ROUNDS = 4;

const roundKey = (round: number) =>
  round === 0 ? "members" : `members:${round}`;

const roundLabel = (round: number) =>
  round === 0 ? "Users and divisions" : `Divisions checked again (${round})`;

async function reconcileRound(
  ctx: ActionContext,
  round: number,
): Promise<z.infer<typeof membershipSync>> {
  const humans = (await ctx.discord.listMembers())
    .filter((m) => !m.isBot)
    .toSorted((a, b) => a.userId.localeCompare(b.userId));
  return ctx.commit(
    roundKey(round),
    async (tx) => {
      const plan = await reconcileDivisions(tx, ctx.divisions.list(), humans);
      return {
        members: humans.length,
        added: plan.add.length,
        removed: plan.remove.length,
        replaced: plan.merged.length,
      };
    },
    { label: roundLabel(round), result: membershipSync },
  );
}

export async function syncMemberships(
  ctx: ActionContext,
): Promise<MembershipSync> {
  await ctx.divisions.load();
  let last = await reconcileRound(ctx, 0);
  let { added, removed } = last;
  for (let round = 1; round < SYNC_ROUNDS; round += 1) {
    last = await reconcileRound(ctx, round);
    added += last.added;
    removed += last.removed;
    if (last.added + last.removed === 0) {
      return { ...last, added, removed, settled: true };
    }
  }
  return { ...last, added, removed, settled: false };
}
