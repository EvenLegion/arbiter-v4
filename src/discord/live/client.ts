import { once } from "node:events";
import {
  Client,
  Events,
  GatewayIntentBits,
  type GuildMember,
  type Interaction as DiscordInteraction,
  type PartialGuildMember,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
  RESTEvents,
  Routes,
} from "discord.js";
import type { Log } from "../../log.ts";
import type { Interaction, MemberEvent } from "../interactions.ts";
import { LIMITS } from "../outbound-queue.ts";
import type { Discord } from "../port.ts";
import { liveDiscord } from "./adapter.ts";
import { mapped } from "./errors.ts";
import { roleDifference, roleIdsOf, toMember } from "./members.ts";
import { toInteraction } from "./interactions.ts";

const INVALID_STATUSES = new Set([401, 403, 429]);

export interface Inbound {
  interaction(ix: Interaction): Promise<void>;
  memberEvent(event: MemberEvent): Promise<void>;
}

export interface LiveDiscord {
  readonly discord: Discord;
  registerCommands(
    commands: RESTPutAPIApplicationGuildCommandsJSONBody,
  ): Promise<void>;
  listen(inbound: Inbound): () => void;
  destroy(): Promise<void>;
}

export async function connectDiscord(options: {
  token: string;
  guildId: string;
  log: Log;
  onInvalidResponse: () => void;
}): Promise<LiveDiscord> {
  const { guildId, log } = options;
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates,
    ],
    rest: {
      retries: 0,
      rejectOnRateLimit: (limit) => limit.retryAfter > LIMITS.longestWaitMs,
    },
  });
  client.rest.on(RESTEvents.Response, (_request, response) => {
    if (INVALID_STATUSES.has(response.status)) options.onInvalidResponse();
  });
  client.on(Events.Error, (error) => {
    log.error({ err: error }, "Discord gateway error");
  });
  client.on(Events.Warn, (message) => {
    log.warn(message);
  });

  const ready = once(client, Events.ClientReady);
  await client.login(options.token);
  await ready;
  if (!client.isReady()) throw new Error("Discord client is not ready");
  const guild = client.guilds.cache.get(guildId);
  if (guild === undefined) {
    throw new Error(`The bot is not a member of guild ${guildId}`);
  }
  await guild.members.fetch();
  const applicationId = client.application.id;
  log.info(
    { guildId, members: guild.members.cache.size },
    "Discord gateway ready",
  );

  return {
    discord: liveDiscord(guild, applicationId),
    async registerCommands(commands) {
      await mapped(() =>
        client.rest.put(
          Routes.applicationGuildCommands(applicationId, guildId),
          {
            body: commands,
          },
        ),
      );
      log.info({ commands: commands.length }, "Guild commands registered");
    },
    listen(inbound) {
      const onInteraction = (raw: DiscordInteraction) => {
        const ix = toInteraction(client.rest, raw);
        if (ix === null) {
          log.warn(
            { type: raw.type, id: raw.id },
            "Interaction type not handled",
          );
          return;
        }
        void inbound.interaction(ix);
      };
      const onJoin = (member: GuildMember) => {
        if (member.guild.id !== guildId) return;
        void inbound.memberEvent({
          type: "memberJoined",
          member: toMember(member),
          guildName: member.guild.name,
          joinedAt: member.joinedAt,
        });
      };
      const onUpdate = (
        before: GuildMember | PartialGuildMember,
        after: GuildMember,
      ) => {
        if (after.guild.id !== guildId) return;
        const difference = roleDifference(roleIdsOf(before), roleIdsOf(after));
        if (difference === null) return;
        void inbound.memberEvent({
          type: "memberRolesChanged",
          member: toMember(after),
          ...difference,
        });
      };
      client.on(Events.InteractionCreate, onInteraction);
      client.on(Events.GuildMemberAdd, onJoin);
      client.on(Events.GuildMemberUpdate, onUpdate);
      return () => {
        client.off(Events.InteractionCreate, onInteraction);
        client.off(Events.GuildMemberAdd, onJoin);
        client.off(Events.GuildMemberUpdate, onUpdate);
      };
    },
    destroy: () => client.destroy(),
  };
}
