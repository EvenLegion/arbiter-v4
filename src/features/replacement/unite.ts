import { eq, sql } from "drizzle-orm";
import {
  divisionMembership,
  eventParticipantStat,
  eventReviewDecision,
} from "../../db/schema/index.ts";
import type { Tx } from "./store.ts";

export async function uniteHistory(
  tx: Tx,
  from: string,
  to: string,
  now: Date,
) {
  return {
    memberships: await uniteMemberships(tx, from, to, now),
    attendance: await uniteAttendance(tx, from, to, now),
    decisions: await uniteDecisions(tx, from, to, now),
  };
}

async function uniteMemberships(tx: Tx, from: string, to: string, now: Date) {
  const rows = await tx
    .delete(divisionMembership)
    .where(eq(divisionMembership.userId, from))
    .returning();
  if (rows.length === 0) return 0;
  await tx
    .insert(divisionMembership)
    .values(rows.map((row) => ({ ...row, userId: to, updatedAt: now })))
    .onConflictDoNothing({
      target: [divisionMembership.userId, divisionMembership.divisionId],
    });
  return rows.length;
}

async function uniteAttendance(tx: Tx, from: string, to: string, now: Date) {
  const rows = await tx
    .delete(eventParticipantStat)
    .where(eq(eventParticipantStat.userId, from))
    .returning();
  if (rows.length === 0) return 0;
  await tx
    .insert(eventParticipantStat)
    .values(rows.map((row) => ({ ...row, userId: to, updatedAt: now })))
    .onConflictDoUpdate({
      target: [
        eventParticipantStat.eventSessionId,
        eventParticipantStat.userId,
      ],
      set: { attendedSeconds: sql`excluded."attendedSeconds"`, updatedAt: now },
      setWhere: sql`excluded."attendedSeconds" > ${eventParticipantStat.attendedSeconds}`,
    });
  return rows.length;
}

async function uniteDecisions(tx: Tx, from: string, to: string, now: Date) {
  const rows = await tx
    .delete(eventReviewDecision)
    .where(eq(eventReviewDecision.targetUserId, from))
    .returning();
  if (rows.length === 0) return 0;
  await tx
    .insert(eventReviewDecision)
    .values(rows.map((row) => ({ ...row, targetUserId: to, updatedAt: now })))
    .onConflictDoUpdate({
      target: [
        eventReviewDecision.eventSessionId,
        eventReviewDecision.targetUserId,
      ],
      set: { decision: "MERIT", updatedAt: now },
      setWhere: sql`excluded."decision" = 'MERIT' and ${eventReviewDecision.decision} <> 'MERIT'`,
    });
  return rows.length;
}
