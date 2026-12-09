import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "../../db/client.ts";
import { user } from "../../db/schema/index.ts";
import type { Member } from "../../discord/port.ts";
import { newBaseNickname } from "./policy.ts";

export interface EnsuredUser {
  readonly id: string;
  readonly discordUserId: string;
  readonly merged: boolean;
}

export type Profile = Pick<
  Member,
  "userId" | "username" | "globalName" | "nickname" | "avatarUrl"
>;

export async function ensureUsers(
  db: Pick<Db, "insert">,
  members: readonly Profile[],
): Promise<EnsuredUser[]> {
  const unique = [
    ...new Map(members.map((m) => [m.userId, m])).values(),
  ].toSorted((a, b) => a.userId.localeCompare(b.userId));
  if (unique.length === 0) return [];
  return db
    .insert(user)
    .values(
      unique.map((member) => ({
        discordUserId: member.userId,
        discordUsername: member.username,
        discordNickname: newBaseNickname(member),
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
    .returning({
      id: sql<string>`coalesce(${user.mergedIntoUserId}, ${user.id})`,
      discordUserId: user.discordUserId,
      merged: sql<boolean>`${user.mergedIntoUserId} is not null`,
    });
}

export async function isMergedAccount(
  db: Pick<Db, "select">,
  discordUserId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.discordUserId, discordUserId),
        isNotNull(user.mergedIntoUserId),
      ),
    );
  return rows.length > 0;
}

export async function mergedAccounts(
  db: Pick<Db, "select">,
  discordUserIds?: readonly string[],
): Promise<Set<string>> {
  if (discordUserIds?.length === 0) return new Set();
  const rows = await db
    .select({ discordUserId: user.discordUserId })
    .from(user)
    .where(
      and(
        isNotNull(user.mergedIntoUserId),
        discordUserIds === undefined
          ? undefined
          : inArray(user.discordUserId, [...discordUserIds]),
      ),
    );
  return new Set(rows.map((row) => row.discordUserId));
}

export async function saveBaseNickname(
  db: Pick<Db, "insert">,
  member: Profile,
  baseNickname: string,
): Promise<{ readonly merged: boolean }> {
  const [row] = await db
    .insert(user)
    .values({
      discordUserId: member.userId,
      discordUsername: member.username,
      discordNickname: baseNickname,
      discordAvatarUrl: member.avatarUrl,
    })
    .onConflictDoUpdate({
      target: user.discordUserId,
      set: {
        discordUsername: sql`excluded."discordUsername"`,
        discordNickname: sql`excluded."discordNickname"`,
        discordAvatarUrl: sql`excluded."discordAvatarUrl"`,
        updatedAt: new Date(),
      },
    })
    .returning({
      merged: sql<boolean>`${user.mergedIntoUserId} is not null`,
    });
  if (row === undefined) throw new Error(`No user ${member.userId}`);
  return row;
}
