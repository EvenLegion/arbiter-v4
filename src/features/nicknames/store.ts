import { eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { division, divisionMembership, user } from "../../db/schema/index.ts";
import type { PrefixDivision, SyncUser } from "./policy.ts";

export interface NicknameInputs {
  readonly baseNickname: string;
  readonly divisions: readonly PrefixDivision[];
}

export async function nicknameInputs(
  db: Pick<Db, "select">,
  discordUserId: string,
): Promise<NicknameInputs | undefined> {
  const rows = await db
    .select({
      baseNickname: user.discordNickname,
      id: division.id,
      code: division.code,
      kind: division.kind,
      displayNamePrefix: division.displayNamePrefix,
    })
    .from(user)
    .leftJoin(divisionMembership, eq(divisionMembership.userId, user.id))
    .leftJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(eq(user.discordUserId, discordUserId));
  const first = rows[0];
  if (first === undefined) return undefined;
  return {
    baseNickname: first.baseNickname,
    divisions: rows.flatMap(({ id, code, kind, displayNamePrefix }) =>
      id === null || code === null || kind === null
        ? []
        : [{ id, code, kind, displayNamePrefix }],
    ),
  };
}

export async function syncUsers(
  db: Db,
  discordUserIds?: readonly string[],
): Promise<SyncUser[]> {
  if (discordUserIds?.length === 0) return [];
  const rows = await db
    .select({
      userId: user.discordUserId,
      username: user.discordUsername,
      baseNickname: user.discordNickname,
      replaced: sql<boolean>`${user.mergedIntoUserId} is not null`,
      id: division.id,
      code: division.code,
      kind: division.kind,
      displayNamePrefix: division.displayNamePrefix,
    })
    .from(user)
    .leftJoin(divisionMembership, eq(divisionMembership.userId, user.id))
    .leftJoin(division, eq(division.id, divisionMembership.divisionId))
    .where(
      discordUserIds === undefined
        ? undefined
        : inArray(user.discordUserId, [...discordUserIds]),
    )
    .orderBy(user.discordUserId);
  const users = new Map<string, SyncUser & { divisions: PrefixDivision[] }>();
  for (const { id, code, kind, displayNamePrefix, ...row } of rows) {
    const found = users.get(row.userId) ?? { ...row, divisions: [] };
    users.set(row.userId, found);
    if (id !== null && code !== null && kind !== null) {
      found.divisions.push({ id, code, kind, displayNamePrefix });
    }
  }
  return [...users.values()];
}
