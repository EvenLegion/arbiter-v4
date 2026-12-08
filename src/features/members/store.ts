import { sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { user } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import { baseNicknameFor } from "./policy.ts";

export interface EnsuredUser {
  readonly id: string;
  readonly discordUserId: string;
}

export type Profile = Pick<
  Member,
  "userId" | "username" | "globalName" | "nickname" | "avatarUrl"
>;

export async function ensureUsers(
  db: Pick<Db, "insert">,
  members: readonly Profile[],
): Promise<EnsuredUser[]> {
  const unique = [...new Map(members.map((m) => [m.userId, m])).values()];
  if (unique.length === 0) return [];
  return db
    .insert(user)
    .values(
      unique.map((member) => ({
        discordUserId: member.userId,
        discordUsername: member.username,
        discordNickname: baseNicknameFor(member),
        discordAvatarUrl: member.avatarUrl,
      })),
    )
    .onConflictDoUpdate({
      target: user.discordUserId,
      set: {
        discordUsername: sql`excluded."discordUsername"`,
        discordAvatarUrl: sql`excluded."discordAvatarUrl"`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: user.id, discordUserId: user.discordUserId });
}
