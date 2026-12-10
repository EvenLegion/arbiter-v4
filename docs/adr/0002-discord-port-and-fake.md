# 0002: A narrow Discord port with a small fake

Status: accepted 2026-12-08.

## Context

There are no dev bot credentials yet, and every feature must be testable without Discord. v3's services take `Guild` and `GuildMember` objects, so its tests mock discord.js in 46 files and stub objects by cast.

## Decision

Feature code never imports `discord.js`. It talks to Discord through two small surfaces defined in `src/discord/`:

- **Inbound**: plain interaction and event objects that the router hands to handlers.
- **Outbound**: the `Discord` port, bound to the one configured guild.

Only `src/discord/live/` imports `discord.js`; lint enforces it. Message payloads are plain objects typed with `discord-api-types/v10` (type-only imports are allowed anywhere). There are no builders: the few pieces every feature needs (a button row, an inline field, a page button, clipping text to a Discord limit, an autocomplete choice name, the message length limit, a plural count) are small functions in `src/discord/message-parts.ts` that return plain objects or strings.

```ts
// src/discord/port.ts (abridged; port.ts is authoritative)
export interface Discord {
  // members and roles (reads come from the gateway cache; getMember asks REST on a miss)
  getMember(userId: string): Promise<Member | null>;
  fetchMember(userId: string): Promise<Member | null>; // REST, not the cache
  listMembers(): Promise<Member[]>;
  listRoles(): Promise<Role[]>;
  listEmojis(): Promise<Emoji[]>; // server emojis it can see and its own application emojis
  addRole(userId: string, roleId: string, reason: string): Promise<void>;
  removeRole(userId: string, roleId: string, reason: string): Promise<void>;
  setNickname(userId: string, nickname: string | null, reason: string): Promise<void>;
  // channels, threads, voice
  channelAccess(channelId: string): Promise<ChannelAccess | null>; // null: no such channel
  listVoiceChannels(): Promise<VoiceChannel[]>;
  voiceMembers(channelId: string): Promise<Member[] | null>; // null: channel missing
  voiceChannelOf(userId: string): Promise<string | null>; // null: not in voice
  renameChannel(channelId: string, name: string, reason: string): Promise<void>;
  createThread(channelId: string, thread: NewThread): Promise<{ threadId: string; starterMessageId?: string }>;
  findThread(channelId: string, name: string): Promise<{ threadId: string; starterMessageId: string | null } | null>;
  listThreads(channelId: string, name: string): Promise<string[]>; // every thread with that name, active and archived
  threadExists(threadId: string): Promise<boolean>;
  archiveThread(threadId: string): Promise<void>;
  findMessage(channelId: string, footer: string): Promise<{ messageId: string } | null>; // the bot's own recent message
  // messages
  sendMessage(channelId: string, message: Message, opts?: { nonce?: string }): Promise<{ messageId: string }>;
  editMessage(channelId: string, messageId: string, message: Message): Promise<void>;
  sendDm(userId: string, message: Message, opts?: { nonce?: string }): Promise<{ messageId: string }>;
  // replies to an acknowledged interaction, by token
  editReply(token: string, message: Message): Promise<void>;
  followUp(token: string, message: Message, opts: { ephemeral: boolean }): Promise<{ messageId: string }>;
  editFollowUp(token: string, messageId: string, message: Message): Promise<void>;
  // scheduling class for everything above (ADR 0003)
  as(priority: "interactive" | "background"): Discord;
}
```

Inbound interactions carry `id`, `token`, `actor` (user ID, role IDs, display fields), parsed `options` or `customId` arguments, and the immediate responses: `reply`, `deferReply`, `deferUpdate`, `update` (components), `showModal`, and `respond` (autocomplete). Gateway events are `memberJoined` and `memberRolesChanged`. The live adapter builds each interaction as a plain object whose responses are function properties, not a class instance, because the router wraps them by copying the object's own properties.

Errors from the port are `DiscordError` with `kind`: `permission`, `unknown_member`, `unknown_channel`, `unknown_message`, `cannot_dm`, `invalid`, `rate_limited` (with `retryAfterMs`), `unavailable`, `token_expired`, `already_acknowledged` (another instance answered first, [ADR 0015](0015-zero-downtime-upgrades.md)). The action engine classifies them ([ADR 0001](0001-durable-actions.md)).

### FakeDiscord: a recorder, not a simulation

`src/discord/fake.ts` implements the port in about 250 lines:

- **State is plain data the test supplies**: members with their roles and nicknames, roles, voice channels and who is in them. Reads return it.
- **Every write is recorded** in `fake.calls` as `{ method, args }`, and applied to that data where a later read depends on it (roles, nicknames). IDs for new threads and messages come from a counter.
- **`fake.failNext(method, error)`** makes the next call to a method reject with a `DiscordError`.

That is all. It does not enforce Discord's limits, model the gateway or the interaction lifecycle, or know about rate limits, and it is not a general mocking tool. Limits our code must respect (a 32-character nickname, a 100-character custom ID, 25 choices) are checked by our own pure functions, which have unit tests. What Discord itself does is verified in the [smoke test](../plan/dev-guild-smoke-test.md).

A test that needs an inbound interaction builds a plain object with `src/testing/interaction.ts`; its response functions record what was sent.

A new port method is added to the port, the fake and the live adapter in the same PR, with a line in the smoke test.

### Live adapter

`src/discord/live/` translates between discord.js and the port and holds no rules. It is checked by types in CI and by the dev-guild smoke test, which is why it must stay free of branching logic.

## Consequences

- No test needs a token, and none mocks discord.js.
- The fake stays small because it promises nothing about Discord. Behaviour that only real Discord shows (permissions, limits, rate limits, rendering, each command end to end) waits for the smoke test.
- Swapping or upgrading discord.js touches one folder.
