import type { GuildMember, PartialGuildMember } from "discord.js";
import type { Member } from "../port.ts";

export interface RoleDifference {
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export function roleDifference(
  before: readonly string[],
  after: readonly string[],
): RoleDifference | null {
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  return added.length === 0 && removed.length === 0 ? null : { added, removed };
}

export function roleIdsOf(member: GuildMember | PartialGuildMember): string[] {
  return [...member.roles.cache.keys()].filter((id) => id !== member.guild.id);
}

export function toMember(member: GuildMember): Member {
  return {
    userId: member.id,
    username: member.user.username,
    globalName: member.user.globalName,
    nickname: member.nickname,
    avatarUrl: member.user.displayAvatarURL(),
    roleIds: roleIdsOf(member),
    isBot: member.user.bot,
    isOwner: member.id === member.guild.ownerId,
  };
}
