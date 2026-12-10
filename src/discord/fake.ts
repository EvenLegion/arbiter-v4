import type {
  ChannelAccess,
  Discord,
  DiscordError,
  Emoji,
  Member,
  Message,
  NewThread,
  Role,
  VoiceChannel,
} from "./port.ts";

export type Method = Exclude<keyof Discord, "as" | "gatewayReady">;

export interface Call {
  readonly method: Method;
  readonly args: readonly unknown[];
}

export interface FakeThread {
  readonly threadId: string;
  readonly channelId: string;
  readonly name: string;
  readonly starterMessageId?: string;
}

export interface FakeMessage {
  readonly messageId: string;
  readonly channelId: string;
  readonly message: Message;
  readonly nonce?: string;
}

export interface FakeData {
  members: Member[];
  roles: Role[];
  emojis: Emoji[];
  channels: Record<string, ChannelAccess>;
  voiceChannels: VoiceChannel[];
  voice: Record<string, Member[]>;
  threads: FakeThread[];
  messages: FakeMessage[];
  gatewayReady: boolean;
}

type Nonce = { nonce?: string } | undefined;

export class FakeDiscord implements Discord {
  readonly data: FakeData;
  readonly calls: Call[] = [];
  private readonly failures = new Map<Method, DiscordError[]>();
  private lastId = 0;

  constructor(data: Partial<FakeData> = {}) {
    this.data = {
      members: [],
      roles: [],
      emojis: [],
      channels: {},
      voiceChannels: [],
      voice: {},
      threads: [],
      messages: [],
      gatewayReady: true,
      ...data,
    };
  }

  failNext(method: Method, error: DiscordError): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), error]);
  }

  private async read<T>(method: Method, value: T): Promise<T> {
    const error = this.failures.get(method)?.shift();
    if (error !== undefined) throw error;
    return value;
  }

  private async write(method: Method, args: unknown[]): Promise<string> {
    await this.read(method, null);
    this.calls.push({ method, args });
    this.lastId += 1;
    return String(this.lastId);
  }

  private patchMember(userId: string, change: (member: Member) => Member) {
    this.data.members = this.data.members.map((member) =>
      member.userId === userId ? change(member) : member,
    );
  }

  getMember(userId: string) {
    const member = this.data.members.find((m) => m.userId === userId);
    return this.read("getMember", member ?? null);
  }

  fetchMember(userId: string) {
    const member = this.data.members.find((m) => m.userId === userId);
    return this.read("fetchMember", member ?? null);
  }

  listMembers() {
    return this.read("listMembers", [...this.data.members]);
  }

  listRoles() {
    return this.read("listRoles", [...this.data.roles]);
  }

  listEmojis() {
    return this.read("listEmojis", [...this.data.emojis]);
  }

  async addRole(userId: string, roleId: string, reason: string) {
    await this.write("addRole", [userId, roleId, reason]);
    this.patchMember(userId, (member) => ({
      ...member,
      roleIds: [...new Set([...member.roleIds, roleId])],
    }));
  }

  async removeRole(userId: string, roleId: string, reason: string) {
    await this.write("removeRole", [userId, roleId, reason]);
    this.patchMember(userId, (member) => ({
      ...member,
      roleIds: member.roleIds.filter((id) => id !== roleId),
    }));
  }

  async setNickname(userId: string, nickname: string | null, reason: string) {
    await this.write("setNickname", [userId, nickname, reason]);
    this.patchMember(userId, (member) => ({ ...member, nickname }));
  }

  listVoiceChannels() {
    return this.read("listVoiceChannels", [...this.data.voiceChannels]);
  }

  gatewayReady() {
    return this.data.gatewayReady;
  }

  voiceMembers(channelId: string) {
    const known = this.data.voiceChannels.some((c) => c.id === channelId);
    const members = this.data.voice[channelId] ?? [];
    return this.read("voiceMembers", known ? [...members] : null);
  }

  channelAccess(channelId: string) {
    return this.read("channelAccess", this.data.channels[channelId] ?? null);
  }

  voiceChannelOf(userId: string) {
    const entry = Object.entries(this.data.voice).find(([, members]) =>
      members.some((member) => member.userId === userId),
    );
    return this.read("voiceChannelOf", entry?.[0] ?? null);
  }

  async renameChannel(channelId: string, name: string, reason: string) {
    await this.write("renameChannel", [channelId, name, reason]);
  }

  async createThread(channelId: string, thread: NewThread) {
    const threadId = await this.write("createThread", [channelId, thread]);
    const { name } = thread;
    if (thread.message === undefined) {
      this.data.threads.push({ threadId, channelId, name });
      return { threadId };
    }
    const starterMessageId = `${threadId}-starter`;
    this.data.threads.push({ threadId, channelId, name, starterMessageId });
    return { threadId, starterMessageId };
  }

  threadExists(threadId: string) {
    const exists = this.data.threads.some((t) => t.threadId === threadId);
    return this.read("threadExists", exists);
  }

  findThread(channelId: string, name: string) {
    const thread = this.data.threads.find(
      (t) => t.channelId === channelId && t.name === name,
    );
    const found =
      thread === undefined
        ? null
        : {
            threadId: thread.threadId,
            starterMessageId: thread.starterMessageId ?? null,
          };
    return this.read("findThread", found);
  }

  listThreads(channelId: string, name: string) {
    const threads = this.data.threads.filter(
      (t) => t.channelId === channelId && t.name === name,
    );
    return this.read(
      "listThreads",
      threads.map((t) => t.threadId),
    );
  }

  async archiveThread(threadId: string) {
    await this.write("archiveThread", [threadId]);
  }

  async sendMessage(channelId: string, message: Message, options?: Nonce) {
    const args = [channelId, message, options];
    const messageId = await this.write("sendMessage", args);
    const nonce = options?.nonce;
    const earlier = this.data.messages.find(
      (m) =>
        nonce !== undefined && m.channelId === channelId && m.nonce === nonce,
    );
    if (earlier !== undefined) return { messageId: earlier.messageId };
    this.data.messages.push({
      messageId,
      channelId,
      message,
      ...(nonce === undefined ? {} : { nonce }),
    });
    return { messageId };
  }

  findMessage(channelId: string, footer: string) {
    const found = this.data.messages.find(
      (m) =>
        m.channelId === channelId &&
        m.message.embeds?.some((embed) => embed.footer?.text === footer),
    );
    return this.read(
      "findMessage",
      found === undefined ? null : { messageId: found.messageId },
    );
  }

  findOwnMessage(
    channelId: string,
    search: { readonly after: Date; readonly content: string },
  ) {
    const found = this.data.messages.find(
      (m) => m.channelId === channelId && m.message.content === search.content,
    );
    return this.read(
      "findOwnMessage",
      found === undefined ? null : { messageId: found.messageId },
    );
  }

  async editMessage(channelId: string, messageId: string, message: Message) {
    await this.write("editMessage", [channelId, messageId, message]);
  }

  async sendDm(userId: string, message: Message, options?: Nonce) {
    return {
      messageId: await this.write("sendDm", [userId, message, options]),
    };
  }

  async editReply(token: string, message: Message) {
    await this.write("editReply", [token, message]);
  }

  async followUp(
    token: string,
    message: Message,
    options: { ephemeral: boolean },
  ) {
    return {
      messageId: await this.write("followUp", [token, message, options]),
    };
  }

  async editFollowUp(token: string, messageId: string, message: Message) {
    await this.write("editFollowUp", [token, messageId, message]);
  }

  as(): Discord {
    return this;
  }
}
