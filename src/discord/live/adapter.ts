import {
  ChannelType,
  type Guild,
  MessageFlags,
  PermissionFlagsBits,
  type RequestData,
  type RouteLike,
  Routes,
  SnowflakeUtil,
  Status,
  ThreadAutoArchiveDuration,
} from "discord.js";
import { z } from "zod";
import {
  DiscordError,
  type Discord,
  type Message,
  type NewThread,
  type TextFile,
} from "../port.ts";
import { mapped } from "./errors.ts";
import { toMember } from "./members.ts";

const created = z.object({ id: z.string() });

const recentMessages = z.array(
  z.object({
    id: z.string(),
    author: z.object({ id: z.string() }),
    embeds: z.array(
      z.object({ footer: z.object({ text: z.string() }).optional() }),
    ),
  }),
);

const ownMessages = z.array(
  z.object({
    id: z.string(),
    author: z.object({ id: z.string() }),
    content: z.string(),
  }),
);

const archivedThreads = z.object({
  threads: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      thread_metadata: z.object({ archive_timestamp: z.string() }),
    }),
  ),
  has_more: z.boolean(),
});

const firstMessages = z.array(
  z.object({ id: z.string(), author: z.object({ id: z.string() }) }),
);

export type Flagged = Omit<Message, "flags"> & {
  readonly flags?: number | undefined;
};

export function withEphemeral(message: Message, ephemeral: boolean): Flagged {
  if (!ephemeral) return message;
  return { ...message, flags: (message.flags ?? 0) | MessageFlags.Ephemeral };
}

const withNonce = (message: Message, options?: { nonce?: string }) =>
  options?.nonce === undefined
    ? message
    : { ...message, nonce: options.nonce, enforce_nonce: true };

export function upload(message: {
  readonly files?: readonly TextFile[];
}): RequestData {
  const { files = [], ...body } = message;
  if (files.length === 0) return { body };
  return {
    body: {
      ...body,
      attachments: files.map((file, id) => ({ id, filename: file.name })),
    },
    files: files.map((file) => ({
      name: file.name,
      data: Buffer.from(file.content),
    })),
  };
}

type Verb = "get" | "post" | "put" | "patch" | "delete";

export function liveDiscord(
  guild: Guild,
  applicationId: string,
  membersLoaded: () => Promise<void>,
): Discord {
  const guildId = guild.id;
  const call = (verb: Verb, route: RouteLike, options: RequestData = {}) =>
    mapped(() => guild.client.rest[verb](route, options));
  const write = async (verb: Verb, route: RouteLike, options: RequestData) => {
    await call(verb, route, options);
  };
  const idOf = async (verb: Verb, route: RouteLike, options: RequestData) =>
    created.parse(await call(verb, route, options)).id;
  const send = async (channelId: string, message: Message) => ({
    messageId: await idOf(
      "post",
      Routes.channelMessages(channelId),
      upload(message),
    ),
  });

  async function createThread(channelId: string, thread: NewThread) {
    const forum =
      guild.channels.cache.get(channelId)?.type === ChannelType.GuildForum;
    const threadId = await idOf("post", Routes.threads(channelId), {
      body: {
        name: thread.name,
        auto_archive_duration: ThreadAutoArchiveDuration.OneWeek,
        ...(forum
          ? { message: thread.message }
          : { type: ChannelType.PublicThread }),
      },
      ...(thread.reason === undefined ? {} : { reason: thread.reason }),
    });
    if (forum) return { threadId, starterMessageId: threadId };
    if (thread.message === undefined) return { threadId };
    const { messageId } = await send(threadId, thread.message);
    return { threadId, starterMessageId: messageId };
  }

  async function starterOf(channelId: string, threadId: string) {
    if (guild.channels.cache.get(channelId)?.type === ChannelType.GuildForum) {
      return threadId;
    }
    const query = new URLSearchParams({ after: "0", limit: "10" });
    const earliest = firstMessages.parse(
      await call("get", Routes.channelMessages(threadId), { query }),
    );
    const botId = guild.client.user?.id ?? applicationId;
    const mine = earliest
      .filter((m) => m.author.id === botId)
      .map((m) => BigInt(m.id));
    return mine.length === 0
      ? null
      : String(mine.reduce((a, b) => (a < b ? a : b)));
  }

  async function archived(
    channelId: string,
    name: string,
    stopAtFirst: boolean,
    before?: string,
  ): Promise<string[]> {
    const query = new URLSearchParams({ limit: "100" });
    if (before !== undefined) query.set("before", before);
    const page = archivedThreads.parse(
      await call("get", Routes.channelThreads(channelId, "public"), { query }),
    );
    const ids = page.threads.filter((t) => t.name === name).map((t) => t.id);
    const last = page.threads.at(-1);
    if ((stopAtFirst && ids.length > 0) || !page.has_more || !last) return ids;
    const next = last.thread_metadata.archive_timestamp;
    return [...ids, ...(await archived(channelId, name, stopAtFirst, next))];
  }

  async function findThread(channelId: string, name: string) {
    const active = guild.channels.cache.find(
      (channel) =>
        channel.isThread() &&
        channel.parentId === channelId &&
        channel.name === name,
    );
    const threadId = active?.id ?? (await archived(channelId, name, true))[0];
    if (threadId === undefined) return null;
    return { threadId, starterMessageId: await starterOf(channelId, threadId) };
  }

  async function listThreads(channelId: string, name: string) {
    const active = guild.channels.cache
      .filter(
        (channel) =>
          channel.isThread() &&
          channel.parentId === channelId &&
          channel.name === name,
      )
      .map((channel) => channel.id);
    const old = await archived(channelId, name, false);
    return [...new Set([...active, ...old])];
  }

  async function findMessage(channelId: string, footer: string) {
    const messages = recentMessages.parse(
      await call("get", Routes.channelMessages(channelId), {
        query: new URLSearchParams({ limit: "50" }),
      }),
    );
    const own = guild.client.user.id;
    const match = messages.find(
      (m) =>
        m.author.id === own && m.embeds.some((e) => e.footer?.text === footer),
    );
    return match === undefined ? null : { messageId: match.id };
  }

  async function findOwnMessage(
    channelId: string,
    search: { readonly after: Date; readonly content: string },
  ) {
    const after = SnowflakeUtil.generate({
      timestamp: search.after.getTime(),
    }).toString();
    const messages = ownMessages.parse(
      await call("get", Routes.channelMessages(channelId), {
        query: new URLSearchParams({ after, limit: "100" }),
      }),
    );
    const own = guild.client.user.id;
    const match = messages.find(
      (m) => m.author.id === own && m.content === search.content,
    );
    return match === undefined ? null : { messageId: match.id };
  }

  const adapter: Discord = {
    getMember: async (userId) => {
      const member = guild.members.cache.get(userId);
      return member === undefined ? null : toMember(member);
    },
    fetchMember: async (userId) => {
      try {
        return toMember(
          await mapped(() =>
            guild.members.fetch({ user: userId, cache: false, force: true }),
          ),
        );
      } catch (error) {
        if (error instanceof DiscordError && error.kind === "unknown_member") {
          return null;
        }
        throw error;
      }
    },
    listMembers: async () => {
      await membersLoaded();
      return guild.members.cache.map(toMember);
    },
    listRoles: async () =>
      guild.roles.cache
        .filter((role) => role.id !== guildId)
        .map(({ id, name, position, editable, managed }) => ({
          id,
          name,
          position,
          manageable: editable,
          managed,
        })),
    listEmojis: async () => {
      const own = await mapped(() => guild.client.application.emojis.fetch());
      return [...guild.client.emojis.cache.values(), ...own.values()].map(
        ({ id, animated }) => ({ id, animated }),
      );
    },
    listVoiceChannels: async () =>
      guild.channels.cache
        .filter((channel) => channel.isVoiceBased())
        .map(({ id, name, parentId }) => ({ id, name, parentId })),
    gatewayReady: () => guild.shard.status === Status.Ready,
    channelAccess: async (channelId) => {
      const channel = guild.channels.cache.get(channelId);
      if (channel === undefined) return null;
      const me = guild.members.me;
      const granted = me === null ? null : channel.permissionsFor(me);
      const has = (flag: bigint) => granted?.has(flag) ?? false;
      const inThreads = has(PermissionFlagsBits.SendMessagesInThreads);
      const forum = channel.type === ChannelType.GuildForum;
      return {
        view: has(PermissionFlagsBits.ViewChannel),
        readHistory: has(PermissionFlagsBits.ReadMessageHistory),
        send: channel.isThread()
          ? inThreads
          : has(PermissionFlagsBits.SendMessages),
        startThreads: forum
          ? has(PermissionFlagsBits.SendMessages)
          : has(PermissionFlagsBits.CreatePublicThreads),
        sendInThreads: inThreads,
        embed: has(PermissionFlagsBits.EmbedLinks),
        attach: has(PermissionFlagsBits.AttachFiles),
      };
    },
    voiceMembers: async (channelId) => {
      const channel = guild.channels.cache.get(channelId);
      if (channel?.isVoiceBased() !== true) return null;
      return channel.members.map(toMember);
    },
    voiceChannelOf: async (userId) =>
      guild.voiceStates.cache.get(userId)?.channelId ?? null,
    addRole: (userId, roleId, reason) =>
      write("put", Routes.guildMemberRole(guildId, userId, roleId), { reason }),
    removeRole: (userId, roleId, reason) =>
      write("delete", Routes.guildMemberRole(guildId, userId, roleId), {
        reason,
      }),
    setNickname: (userId, nickname, reason) =>
      write("patch", Routes.guildMember(guildId, userId), {
        body: { nick: nickname },
        reason,
      }),
    renameChannel: (channelId, name, reason) =>
      write("patch", Routes.channel(channelId), { body: { name }, reason }),
    createThread,
    findThread,
    findMessage,
    findOwnMessage,
    listThreads,
    threadExists: async (threadId) => {
      try {
        await call("get", Routes.channel(threadId));
        return true;
      } catch (error) {
        if (error instanceof DiscordError && error.kind === "unknown_channel") {
          return false;
        }
        throw error;
      }
    },
    archiveThread: (threadId) =>
      write("patch", Routes.channel(threadId), { body: { archived: true } }),
    sendMessage: (channelId, message, options) =>
      send(channelId, withNonce(message, options)),
    editMessage: (channelId, messageId, message) =>
      write(
        "patch",
        Routes.channelMessage(channelId, messageId),
        upload(message),
      ),
    sendDm: async (userId, message, options) => {
      const dm = await idOf("post", Routes.userChannels(), {
        body: { recipient_id: userId },
      });
      return send(dm, withNonce(message, options));
    },
    editReply: (token, message) =>
      write("patch", Routes.webhookMessage(applicationId, token), {
        ...upload(message),
        auth: false,
      }),
    followUp: async (token, message, options) => ({
      messageId: await idOf("post", Routes.webhook(applicationId, token), {
        ...upload(withEphemeral(message, options.ephemeral)),
        auth: false,
      }),
    }),
    editFollowUp: (token, messageId, message) =>
      write("patch", Routes.webhookMessage(applicationId, token, messageId), {
        ...upload(message),
        auth: false,
      }),
    as: () => adapter,
  };
  return adapter;
}
