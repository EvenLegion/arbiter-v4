import { once } from "node:events";
import {
  Client,
  Events,
  GatewayIntentBits,
  type Guild,
  type GuildMember,
  type Interaction as DiscordInteraction,
  type PartialGuildMember,
  Partials,
  type RESTPutAPIApplicationGuildCommandsJSONBody,
  REST,
  RESTEvents,
  Routes,
} from "discord.js";
import type { Log } from "../../log.ts";
import { createInboundGate } from "../inbound-gate.ts";
import type { Interaction, MemberEvent } from "../interactions.ts";
import { LIMITS } from "../outbound-queue.ts";
import { DiscordError, type Discord } from "../port.ts";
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
  listen(inbound: Inbound): () => void;
  settled(timeoutMs: number): Promise<number>;
  destroy(): Promise<void>;
}

export async function connectDiscord(options: {
  token: string;
  guildId: string;
  log: Log;
  onInvalidResponse: (status: number) => void;
  onGatewayState: (state: "down" | "up" | "replaced") => void;
}): Promise<LiveDiscord> {
  const { guildId, log } = options;
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates,
    ],
    partials: [Partials.GuildMember],
    rest: {
      retries: 0,
      rejectOnRateLimit: (limit) => limit.retryAfter > LIMITS.longestWaitMs,
    },
  });
  client.rest.on(RESTEvents.Response, (_request, response) => {
    if (INVALID_STATUSES.has(response.status)) {
      options.onInvalidResponse(response.status);
    }
  });
  client.on(Events.Error, (error) => {
    log.error({ err: error }, "Discord gateway error");
  });
  client.on(Events.Warn, (message) => {
    log.warn(message);
  });

  const logFailure = (what: string) => (error: unknown) => {
    log.error({ err: error }, `${what} failed`);
  };
  const gate = createInboundGate<MemberEvent>();
  const onJoin = (member: GuildMember) => {
    if (member.guild.id !== guildId) return;
    gate.push(
      {
        type: "memberJoined",
        member: toMember(member),
        guildName: member.guild.name,
        joinedAt: member.joinedAt,
      },
      logFailure("Member join"),
    );
  };
  const onUpdate = (
    before: GuildMember | PartialGuildMember,
    after: GuildMember,
  ) => {
    if (after.guild.id !== guildId) return;
    const member = toMember(after);
    if (before.partial) {
      gate.push(
        {
          type: "memberRolesChanged",
          member,
          added: [],
          removed: [],
          unknownBefore: true,
        },
        logFailure("Member role change"),
      );
      return;
    }
    const difference = roleDifference(roleIdsOf(before), member.roleIds);
    if (difference === null) return;
    gate.push(
      { type: "memberRolesChanged", member, ...difference },
      logFailure("Member role change"),
    );
  };
  client.on(Events.GuildMemberAdd, onJoin);
  client.on(Events.GuildMemberUpdate, onUpdate);

  const ready = once(client, Events.ClientReady);
  await client.login(options.token);
  await ready;
  if (!client.isReady()) throw new Error("Discord client is not ready");
  client.on(Events.ShardDisconnect, () => {
    options.onGatewayState("down");
  });
  client.on(Events.ShardReconnecting, () => {
    options.onGatewayState("down");
  });
  client.on(Events.ShardResume, () => {
    options.onGatewayState("up");
  });
  client.on(Events.ShardReady, () => {
    options.onGatewayState("replaced");
  });
  const guild = client.guilds.cache.get(guildId);
  if (guild === undefined) {
    throw new Error(`The bot is not a member of guild ${guildId}`);
  }
  await guild.members.fetch();
  const applicationId = client.application.id;
  let refill: Promise<DiscordError | null> = Promise.resolve(null);
  const refetch = (target: Guild) => {
    refill = target.members.fetch({ time: 30_000 }).then(
      (members) => {
        log.info({ members: members.size }, "Guild members refetched");
        return null;
      },
      (error: unknown) => {
        log.error({ err: error }, "Guild members could not be refetched");
        return new DiscordError(
          "unavailable",
          "The server's member list could not be loaded",
          { cause: error },
        );
      },
    );
  };
  const membersLoaded = async () => {
    const awaited = refill;
    const failure = await awaited;
    if (failure === null) return;
    if (refill === awaited) refetch(guild);
    throw failure;
  };
  client.on(Events.GuildAvailable, (available: Guild) => {
    if (available.id === guildId) refetch(available);
  });
  log.info(
    { guildId, members: guild.members.cache.size },
    "Discord gateway ready",
  );

  return {
    discord: liveDiscord(guild, applicationId, membersLoaded),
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
        gate.track(inbound.interaction(ix), logFailure("Interaction"));
      };
      client.on(Events.InteractionCreate, onInteraction);
      gate.open((event) => inbound.memberEvent(event));
      return () => {
        client.off(Events.InteractionCreate, onInteraction);
        client.off(Events.GuildMemberAdd, onJoin);
        client.off(Events.GuildMemberUpdate, onUpdate);
        gate.close();
      };
    },
    settled: (timeoutMs) => gate.settled(timeoutMs),
    destroy: () => client.destroy(),
  };
}

export async function registerGuildCommands(options: {
  token: string;
  guildId: string;
  commands: RESTPutAPIApplicationGuildCommandsJSONBody;
  log: Log;
}): Promise<void> {
  const rest = new REST({ retries: 0 }).setToken(options.token);
  const application = await mapped(() => rest.get(Routes.currentApplication()));
  const applicationId: unknown = Reflect.get(Object(application), "id");
  if (typeof applicationId !== "string") {
    throw new Error("Discord returned no application ID for this token");
  }
  await mapped(() =>
    rest.put(Routes.applicationGuildCommands(applicationId, options.guildId), {
      body: options.commands,
    }),
  );
  options.log.info(
    { guildId: options.guildId, commands: options.commands.length },
    "Guild commands registered",
  );
}
