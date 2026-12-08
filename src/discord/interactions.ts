import type {
  APIApplicationCommandOptionChoice,
  APIModalInteractionResponseCallbackData,
} from "discord-api-types/v10";
import type { Member, Message } from "./port.ts";

export type Reply = Message & { readonly ephemeral?: boolean };

export type Modal = APIModalInteractionResponseCallbackData;

export type Choice = APIApplicationCommandOptionChoice;

export type OptionValue = string | number | boolean;

export interface Actor {
  readonly userId: string;
  readonly roleIds: readonly string[];
  readonly username: string;
  readonly globalName: string | null;
  readonly nickname: string | null;
}

interface Base {
  readonly id: string;
  readonly token: string;
  readonly guildId: string | null;
  readonly actor: Actor;
}

interface Replies {
  reply(message: Reply): Promise<void>;
  deferReply(options: { ephemeral: boolean }): Promise<void>;
}

interface ComponentReplies extends Replies {
  deferUpdate(): Promise<void>;
  update(message: Message): Promise<void>;
}

export interface CommandInteraction extends Base, Replies {
  readonly type: "command";
  readonly command: string;
  readonly options: Readonly<Record<string, OptionValue>>;
  showModal(modal: Modal): Promise<void>;
}

export interface ButtonInteraction extends Base, ComponentReplies {
  readonly type: "button";
  readonly customId: string;
  readonly messageId: string;
  showModal(modal: Modal): Promise<void>;
}

export interface ModalInteraction extends Base, ComponentReplies {
  readonly type: "modal";
  readonly customId: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface AutocompleteInteraction extends Base {
  readonly type: "autocomplete";
  readonly command: string;
  readonly options: Readonly<Record<string, OptionValue>>;
  readonly focused: { readonly name: string; readonly value: string };
  respond(choices: Choice[]): Promise<void>;
}

export type Interaction =
  | CommandInteraction
  | ButtonInteraction
  | ModalInteraction
  | AutocompleteInteraction;

export interface MemberJoined {
  readonly type: "memberJoined";
  readonly member: Member;
  readonly guildName: string;
  readonly joinedAt: Date | null;
}

export interface MemberRolesChanged {
  readonly type: "memberRolesChanged";
  readonly member: Member;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly unknownBefore?: boolean;
}

export type MemberEvent = MemberJoined | MemberRolesChanged;
