import {
  ApplicationCommandOptionType,
  type AutocompleteInteraction,
  type BaseInteraction,
  type ChatInputCommandInteraction,
  type CommandInteractionOption,
  ComponentType,
  type Interaction as DiscordInteraction,
  InteractionResponseType,
  type REST,
  Routes,
} from "discord.js";
import type {
  Actor,
  Choice,
  Interaction,
  Modal,
  OptionValue,
  Reply,
} from "../interactions.ts";
import type { Message } from "../port.ts";
import { type Flagged, upload, withEphemeral } from "./adapter.ts";
import { mapped } from "./errors.ts";
import { roleIdsOf } from "./members.ts";

type Callback = {
  readonly type: InteractionResponseType;
  readonly data?: object;
};

const NESTING = new Set([
  ApplicationCommandOptionType.Subcommand,
  ApplicationCommandOptionType.SubcommandGroup,
]);

function leafOptions(
  options: readonly CommandInteractionOption[],
): readonly CommandInteractionOption[] {
  const nested = options.find((option) => NESTING.has(option.type));
  return nested === undefined ? options : leafOptions(nested.options ?? []);
}

function command(ix: ChatInputCommandInteraction | AutocompleteInteraction) {
  const path = [
    ix.commandName,
    ix.options.getSubcommandGroup(false),
    ix.options.getSubcommand(false),
  ];
  const options: Record<string, OptionValue> = Object.fromEntries(
    leafOptions(ix.options.data).flatMap((option) =>
      option.value === undefined ? [] : [[option.name, option.value]],
    ),
  );
  return { command: path.filter((part) => part !== null).join(" "), options };
}

function actor(ix: BaseInteraction): Actor {
  const member = ix.inCachedGuild() ? ix.member : null;
  return {
    userId: ix.user.id,
    roleIds: member === null ? [] : roleIdsOf(member),
    username: ix.user.username,
    globalName: ix.user.globalName,
    nickname: member?.nickname ?? null,
  };
}

function responses(rest: REST, ix: BaseInteraction) {
  const respond = async ({ type, data }: Callback, files?: Flagged) => {
    const request = files === undefined ? { body: data } : upload(files);
    await mapped(() =>
      rest.post(Routes.interactionCallback(ix.id, ix.token), {
        ...request,
        body: { type, data: request.body },
        auth: false,
      }),
    );
  };
  const base = {
    id: ix.id,
    token: ix.token,
    guildId: ix.guildId,
    actor: actor(ix),
  };
  return {
    base,
    respond,
    replies: {
      ...base,
      reply: ({ ephemeral = false, ...message }: Reply) =>
        respond(
          { type: InteractionResponseType.ChannelMessageWithSource },
          withEphemeral(message, ephemeral),
        ),
      deferReply: ({ ephemeral }: { ephemeral: boolean }) =>
        respond({
          type: InteractionResponseType.DeferredChannelMessageWithSource,
          data: withEphemeral({}, ephemeral),
        }),
    },
    components: {
      deferUpdate: () =>
        respond({ type: InteractionResponseType.DeferredMessageUpdate }),
      update: (message: Message) =>
        respond({ type: InteractionResponseType.UpdateMessage }, message),
    },
    showModal: (modal: Modal) =>
      respond({ type: InteractionResponseType.Modal, data: modal }),
  };
}

export function toInteraction(
  rest: REST,
  ix: DiscordInteraction,
): Interaction | null {
  const { base, respond, replies, components, showModal } = responses(rest, ix);
  if (ix.isChatInputCommand()) {
    return { ...replies, ...command(ix), type: "command", showModal };
  }
  if (ix.isAutocomplete()) {
    const focused = ix.options.getFocused(true);
    return {
      ...base,
      ...command(ix),
      type: "autocomplete",
      focused: { name: focused.name, value: focused.value },
      respond: (choices: Choice[]) =>
        respond({
          type: InteractionResponseType.ApplicationCommandAutocompleteResult,
          data: { choices },
        }),
    };
  }
  if (ix.isButton()) {
    return {
      ...replies,
      ...components,
      type: "button",
      customId: ix.customId,
      messageId: ix.message.id,
      showModal,
    };
  }
  if (ix.isModalSubmit()) {
    return {
      ...replies,
      ...components,
      type: "modal",
      customId: ix.customId,
      fields: Object.fromEntries(
        [...ix.fields.fields.values()].flatMap((field) =>
          field.type === ComponentType.TextInput
            ? [[field.customId, field.value]]
            : [],
        ),
      ),
    };
  }
  return null;
}
