import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { division, divisionMembership } from "../../db/schema/index.ts";
import { meritTotalsByUser } from "../merits/store.ts";
import {
  BREAKDOWN_CODES,
  divisionBreakdown,
  type Breakdown,
} from "./policy.ts";

export async function breakdownByDivision(db: Db): Promise<Breakdown> {
  const totals = meritTotalsByUser(db);
  const members = await db
    .select({
      total: totals.total,
      codes: sql<string[]>`array_agg(${division.code})`,
    })
    .from(divisionMembership)
    .innerJoin(
      division,
      and(
        eq(division.id, divisionMembership.divisionId),
        inArray(division.code, [...BREAKDOWN_CODES]),
      ),
    )
    .innerJoin(totals, eq(totals.userId, divisionMembership.userId))
    .groupBy(divisionMembership.userId, totals.total);
  return divisionBreakdown(members);
}
