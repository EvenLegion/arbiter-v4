import type { Clock } from "../../clock.ts";
import type { Discord } from "../../discord/port.ts";

export const ECHO_WINDOW_MS = 60_000;

export interface RoleChange {
  readonly userId: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

type Edit = "add" | "remove";

export interface EchoFilter {
  watch(discord: Discord): Discord;
  isEcho(change: RoleChange): boolean;
}

const key = (userId: string, roleId: string, edit: Edit) =>
  `${userId}:${roleId}:${edit}`;

export function createEchoFilter(clock: Clock): EchoFilter {
  const recent = new Map<string, number>();
  const prune = (now: number) => {
    for (const [k, at] of recent) {
      if (now - at > ECHO_WINDOW_MS) recent.delete(k);
    }
  };
  const record = (userId: string, roleId: string, edit: Edit) => {
    const now = clock.now().getTime();
    prune(now);
    recent.set(key(userId, roleId, edit), now);
  };

  function watch(discord: Discord): Discord {
    return {
      getMember: (userId) => discord.getMember(userId),
      fetchMember: (userId) => discord.fetchMember(userId),
      listMembers: () => discord.listMembers(),
      listRoles: () => discord.listRoles(),
      setNickname: (userId, nickname, reason) =>
        discord.setNickname(userId, nickname, reason),
      listVoiceChannels: () => discord.listVoiceChannels(),
      voiceMembers: (channelId) => discord.voiceMembers(channelId),
      renameChannel: (channelId, name, reason) =>
        discord.renameChannel(channelId, name, reason),
      createThread: (channelId, thread) =>
        discord.createThread(channelId, thread),
      findThread: (channelId, name) => discord.findThread(channelId, name),
      archiveThread: (threadId) => discord.archiveThread(threadId),
      sendMessage: (channelId, message, options) =>
        discord.sendMessage(channelId, message, options),
      editMessage: (channelId, messageId, message) =>
        discord.editMessage(channelId, messageId, message),
      sendDm: (userId, message, options) =>
        discord.sendDm(userId, message, options),
      editReply: (token, message) => discord.editReply(token, message),
      followUp: (token, message, options) =>
        discord.followUp(token, message, options),
      addRole: (userId, roleId, reason) => {
        record(userId, roleId, "add");
        return discord.addRole(userId, roleId, reason);
      },
      removeRole: (userId, roleId, reason) => {
        record(userId, roleId, "remove");
        return discord.removeRole(userId, roleId, reason);
      },
      as: (priority) => watch(discord.as(priority)),
    };
  }

  function isEcho(change: RoleChange): boolean {
    prune(clock.now().getTime());
    const keys = [
      ...change.added.map((r) => key(change.userId, r, "add")),
      ...change.removed.map((r) => key(change.userId, r, "remove")),
    ];
    if (keys.length === 0 || !keys.every((k) => recent.has(k))) return false;
    for (const k of keys) recent.delete(k);
    return true;
  }

  return { watch, isEcho };
}
