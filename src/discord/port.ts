import type { RESTPostAPIChannelMessageJSONBody } from "discord-api-types/v10";

export interface TextFile {
  readonly name: string;
  readonly content: string;
}

export type Message = Omit<
  RESTPostAPIChannelMessageJSONBody,
  "nonce" | "enforce_nonce" | "attachments"
> & { readonly files?: readonly TextFile[] };

export type Priority = "interactive" | "background";

export interface Member {
  readonly userId: string;
  readonly username: string;
  readonly globalName: string | null;
  readonly nickname: string | null;
  readonly avatarUrl: string;
  readonly roleIds: readonly string[];
  readonly isBot: boolean;
  readonly isOwner: boolean;
}

export interface Emoji {
  readonly id: string;
  readonly animated: boolean;
}

export interface Role {
  readonly id: string;
  readonly name: string;
  readonly position: number;
  readonly manageable: boolean;
  readonly managed: boolean;
}

export interface ChannelAccess {
  readonly view: boolean;
  readonly readHistory: boolean;
  readonly send: boolean;
  readonly startThreads: boolean;
  readonly sendInThreads: boolean;
  readonly embed: boolean;
  readonly attach: boolean;
}

export interface VoiceChannel {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

export interface NewThread {
  readonly name: string;
  readonly message?: Message;
  readonly reason?: string;
}

export interface Discord {
  getMember(userId: string): Promise<Member | null>;
  fetchMember(userId: string): Promise<Member | null>;
  listMembers(): Promise<Member[]>;
  listRoles(): Promise<Role[]>;
  listEmojis(): Promise<Emoji[]>;
  addRole(userId: string, roleId: string, reason: string): Promise<void>;
  removeRole(userId: string, roleId: string, reason: string): Promise<void>;
  setNickname(
    userId: string,
    nickname: string | null,
    reason: string,
  ): Promise<void>;
  channelAccess(channelId: string): Promise<ChannelAccess | null>;
  listVoiceChannels(): Promise<VoiceChannel[]>;
  gatewayReady(): boolean;
  voiceMembers(channelId: string): Promise<Member[] | null>;
  voiceChannelOf(userId: string): Promise<string | null>;
  renameChannel(channelId: string, name: string, reason: string): Promise<void>;
  createThread(
    channelId: string,
    thread: NewThread,
  ): Promise<{ threadId: string; starterMessageId?: string }>;
  findThread(
    channelId: string,
    name: string,
  ): Promise<{ threadId: string; starterMessageId: string | null } | null>;
  listThreads(channelId: string, name: string): Promise<string[]>;
  threadExists(threadId: string): Promise<boolean>;
  archiveThread(threadId: string): Promise<void>;
  findMessage(
    channelId: string,
    footer: string,
  ): Promise<{ messageId: string } | null>;
  findOwnMessage(
    channelId: string,
    search: { readonly after: Date; readonly content: string },
  ): Promise<{ messageId: string } | null>;
  sendMessage(
    channelId: string,
    message: Message,
    options?: { nonce?: string },
  ): Promise<{ messageId: string }>;
  editMessage(
    channelId: string,
    messageId: string,
    message: Message,
  ): Promise<void>;
  sendDm(
    userId: string,
    message: Message,
    options?: { nonce?: string },
  ): Promise<{ messageId: string }>;
  editReply(token: string, message: Message): Promise<void>;
  followUp(
    token: string,
    message: Message,
    options: { ephemeral: boolean },
  ): Promise<{ messageId: string }>;
  editFollowUp(
    token: string,
    messageId: string,
    message: Message,
  ): Promise<void>;
  as(priority: Priority): Discord;
}

export type DiscordErrorKind =
  | "permission"
  | "unknown_member"
  | "unknown_channel"
  | "unknown_message"
  | "cannot_dm"
  | "invalid"
  | "rate_limited"
  | "unavailable"
  | "token_expired"
  | "already_acknowledged";

export class DiscordError extends Error {
  override readonly name = "DiscordError";
  readonly kind: DiscordErrorKind;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: DiscordErrorKind,
    message: string = kind,
    options: { retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs;
  }
}
