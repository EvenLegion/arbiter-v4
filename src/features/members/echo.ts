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
  forget(userId: string): void;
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
  const edited = async (
    userId: string,
    roleId: string,
    edit: Edit,
    call: () => Promise<void>,
  ) => {
    const now = clock.now().getTime();
    prune(now);
    const k = key(userId, roleId, edit);
    recent.set(k, now);
    await call().catch((error: unknown) => {
      if (recent.get(k) === now) recent.delete(k);
      throw error;
    });
  };

  function watch(discord: Discord): Discord {
    return {
      getMember: (userId) => discord.getMember(userId),
      fetchMember: (userId) => discord.fetchMember(userId),
      listMembers: () => discord.listMembers(),
      listRoles: () => discord.listRoles(),
      listEmojis: () => discord.listEmojis(),
      setNickname: (userId, nickname, reason) =>
        discord.setNickname(userId, nickname, reason),
      listVoiceChannels: () => discord.listVoiceChannels(),
      gatewayReady: () => discord.gatewayReady(),
      voiceMembers: (channelId) => discord.voiceMembers(channelId),
      voiceChannelOf: (userId) => discord.voiceChannelOf(userId),
      channelAccess: (channelId) => discord.channelAccess(channelId),
      renameChannel: (channelId, name, reason) =>
        discord.renameChannel(channelId, name, reason),
      createThread: (channelId, thread) =>
        discord.createThread(channelId, thread),
      findThread: (channelId, name) => discord.findThread(channelId, name),
      listThreads: (channelId, name) => discord.listThreads(channelId, name),
      threadExists: (threadId) => discord.threadExists(threadId),
      archiveThread: (threadId) => discord.archiveThread(threadId),
      sendMessage: (channelId, message, options) =>
        discord.sendMessage(channelId, message, options),
      editMessage: (channelId, messageId, message) =>
        discord.editMessage(channelId, messageId, message),
      findMessage: (channelId, footer) =>
        discord.findMessage(channelId, footer),
      findOwnMessage: (channelId, search) =>
        discord.findOwnMessage(channelId, search),
      sendDm: (userId, message, options) =>
        discord.sendDm(userId, message, options),
      editReply: (token, message) => discord.editReply(token, message),
      followUp: (token, message, options) =>
        discord.followUp(token, message, options),
      editFollowUp: (token, messageId, message) =>
        discord.editFollowUp(token, messageId, message),
      addRole: (userId, roleId, reason) =>
        edited(userId, roleId, "add", () =>
          discord.addRole(userId, roleId, reason),
        ),
      removeRole: (userId, roleId, reason) =>
        edited(userId, roleId, "remove", () =>
          discord.removeRole(userId, roleId, reason),
        ),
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

  function forget(userId: string): void {
    for (const k of recent.keys()) {
      if (k.startsWith(`${userId}:`)) recent.delete(k);
    }
  }

  return { watch, isEcho, forget };
}
