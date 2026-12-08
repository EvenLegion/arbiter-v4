import { eq } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { division, divisionMembership, user } from "../../db/schema/index.ts";
import type { PrefixDivision } from "./policy.ts";

export interface NicknameInputs {
  readonly baseNickname: string;
  readonly divisions: readonly PrefixDivision[];
}

export async function nicknameInputs(
  db: Db,
  discordUserId: string,
): Promise<NicknameInputs | undefined> {
  const rows = await db
    .select({
      baseNickname: user.discordNickname,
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
    divisions: rows.flatMap(({ code, kind, displayNamePrefix }) =>
      code === null || kind === null ? [] : [{ code, kind, displayNamePrefix }],
    ),
  };
}
