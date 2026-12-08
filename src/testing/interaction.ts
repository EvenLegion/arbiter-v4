import type {
  Actor,
  AutocompleteInteraction,
  ButtonInteraction,
  CommandInteraction,
  OptionValue,
} from "../discord/interactions.ts";
import type { DiscordError } from "../discord/port.ts";

export interface Response {
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface Recorded<I> {
  readonly ix: I;
  readonly responses: Response[];
  failNext(method: string, error: DiscordError): void;
}

export const testActor: Actor = {
  userId: "100000000000000001",
  roleIds: [],
  username: "tester",
  globalName: null,
  nickname: null,
};

let sequence = 0;

function recorder() {
  const responses: Response[] = [];
  const failures = new Map<string, DiscordError>();
  const respond =
    (method: string) =>
    (...args: unknown[]): Promise<void> => {
      const error = failures.get(method);
      failures.delete(method);
      if (error !== undefined) return Promise.reject(error);
      responses.push({ method, args });
      return Promise.resolve();
    };
  const failNext = (method: string, error: DiscordError) => {
    failures.set(method, error);
  };
  sequence += 1;
  const base = {
    id: `interaction-${sequence}`,
    token: `token-${sequence}`,
    guildId: "200000000000000001",
    reply: respond("reply"),
    deferReply: respond("deferReply"),
  };
  return { responses, failNext, respond, base };
}

type Options = { actor?: Actor; options?: Record<string, OptionValue> };

export function commandInteraction(
  command: string,
  { actor = testActor, options = {} }: Options = {},
): Recorded<CommandInteraction> {
  const { responses, failNext, respond, base } = recorder();
  const ix: CommandInteraction = {
    ...base,
    type: "command",
    actor,
    command,
    options,
    showModal: respond("showModal"),
  };
  return { ix, responses, failNext };
}

export function buttonInteraction(
  customId: string,
  { actor = testActor }: Options = {},
): Recorded<ButtonInteraction> {
  const { responses, failNext, respond, base } = recorder();
  const ix: ButtonInteraction = {
    ...base,
    type: "button",
    actor,
    customId,
    messageId: "300000000000000001",
    deferUpdate: respond("deferUpdate"),
    update: respond("update"),
    showModal: respond("showModal"),
  };
  return { ix, responses, failNext };
}

export function autocompleteInteraction(
  command: string,
  focused: string,
  { actor = testActor, options = {} }: Options = {},
): Recorded<AutocompleteInteraction> {
  const { responses, failNext, respond, base } = recorder();
  const ix: AutocompleteInteraction = {
    ...base,
    type: "autocomplete",
    actor,
    command,
    options,
    focused: { name: focused, value: "" },
    respond: respond("respond"),
  };
  return { ix, responses, failNext };
}
