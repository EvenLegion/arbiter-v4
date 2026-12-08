import type { APIEmbedField } from "discord-api-types/v10";
import type { Config } from "../../config.ts";
import type { Message } from "../../discord/port.ts";

const field = (name: string, value: string): APIEmbedField => ({
  name,
  value,
  inline: true,
});

export function welcomeMessage(options: {
  readonly guildName: string;
  readonly userId: string;
  readonly avatarUrl: string;
  readonly channels: Config["channels"];
  readonly at: Date;
}): Message {
  const { userId, channels } = options;
  return {
    content: `<@${userId}>`,
    embeds: [
      {
        color: 0xff3131,
        title: "Welcome to the Even Legion!",
        description: `Hello <@${userId}>, welcome to ${options.guildName}! \n \n`,
        fields: [
          field(
            "Server-Rules",
            `Please make sure to read the <#${channels.welcomeRules}> channel to understand the server rules and guidelines.`,
          ),
          field(
            "Recruitment",
            `If you are interested in joining the Even Legion, please check out the <#${channels.welcomeRecruitment}> channel for more information.`,
          ),
          field(
            "Charter",
            `If you are interested in getting to know how the Even Legion operates, please check out the <#${channels.welcomeCharter}> channel to read our charter.`,
          ),
          field(
            "New Players",
            `If you are new to the game, please check out the <#${channels.welcomeNewPlayers}>. This channel is dedicated to helping new players get started and answering any questions you may have.`,
          ),
        ],
        ...(options.avatarUrl === ""
          ? {}
          : { thumbnail: { url: options.avatarUrl } }),
        timestamp: options.at.toISOString(),
      },
    ],
  };
}
