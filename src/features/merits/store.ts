import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { merit, meritType, user } from "../../db/schema/index.ts";

export async function meritTotals(
  db: Db,
  discordUserIds?: readonly string[],
): Promise<Map<string, number>> {
  if (discordUserIds?.length === 0) return new Map();
  const total = sql<number>`coalesce(sum(coalesce(${merit.points}, ${meritType.meritAmount})), 0)::int`;
  const query = db
    .select({ discordUserId: user.discordUserId, total })
    .from(merit)
    .innerJoin(meritType, eq(meritType.id, merit.meritTypeId))
    .innerJoin(user, eq(user.id, merit.userId));
  const rows = await (
    discordUserIds === undefined
      ? query
      : query.where(inArray(user.discordUserId, [...discordUserIds]))
  ).groupBy(user.discordUserId);
  return new Map(rows.map((row) => [row.discordUserId, row.total]));
}
