import { inArray } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { divisionMembership } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import { ensureUsers } from "../members/store.ts";
import {
  planMemberships,
  type MembershipPlan,
  type RoleDivision,
} from "./policy.ts";

export type Writer = Pick<Db, "insert" | "select" | "delete">;

export interface DivisionReconcile extends MembershipPlan {
  readonly merged: readonly string[];
}

export async function applyMembershipPlan(
  tx: Writer,
  plan: MembershipPlan,
): Promise<void> {
  if (plan.remove.length > 0) {
    const ids = plan.remove.map((row) => row.id);
    await tx
      .delete(divisionMembership)
      .where(inArray(divisionMembership.id, ids));
  }
  if (plan.add.length > 0) {
    await tx
      .insert(divisionMembership)
      .values([...plan.add])
      .onConflictDoNothing({
        target: [divisionMembership.userId, divisionMembership.divisionId],
      });
  }
}

export async function reconcileDivisions(
  tx: Writer,
  divisions: readonly RoleDivision[],
  members: readonly Member[],
): Promise<DivisionReconcile> {
  const ensured = await ensureUsers(tx, members);
  const merged = ensured.filter((u) => u.merged).map((u) => u.discordUserId);
  const userIds = new Map(
    ensured.filter((u) => !u.merged).map((u) => [u.discordUserId, u.id]),
  );
  const reconciled = members.flatMap((m) => {
    const userId = userIds.get(m.userId);
    return userId === undefined ? [] : [{ userId, roleIds: m.roleIds }];
  });
  if (reconciled.length === 0) return { add: [], remove: [], merged };
  const current = await tx
    .select({
      id: divisionMembership.id,
      userId: divisionMembership.userId,
      divisionId: divisionMembership.divisionId,
    })
    .from(divisionMembership)
    .where(inArray(divisionMembership.userId, [...userIds.values()]));
  const plan = planMemberships(divisions, reconciled, current);
  await applyMembershipPlan(tx, plan);
  return { ...plan, merged };
}
