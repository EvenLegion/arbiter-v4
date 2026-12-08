import {
  ApplicationCommandOptionType,
  ApplicationCommandType,
  type APIApplicationCommandBasicOption,
  type APIApplicationCommandSubcommandOption,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord-api-types/v10";
import type { App } from "../app.ts";
import { isRouteId, type RouteId } from "./custom-id.ts";
import type {
  AutocompleteInteraction,
  ButtonInteraction,
  Choice,
  CommandInteraction,
  ModalInteraction,
} from "./interactions.ts";

export type RouteKind = "read" | "ui" | "action" | "choose";

export type Requirement = "member" | "staff" | "eventOperator" | "legionnaire";

export type Visibility = "ephemeral" | "public";

export interface ActionRef {
  readonly kind: string;
}

export type Routed<I> = I & { readonly args: readonly string[] };

type Handler<I> = (ix: I, app: App) => Promise<void>;

type Direct<I> = { readonly kind: "read" | "ui"; readonly run: Handler<I> };

type Recorded = { readonly kind: "action"; readonly action: ActionRef };

type Chosen = {
  readonly kind: "choose";
  readonly choose: (options: CommandInteraction["options"]) => ActionRef | null;
  readonly reply: Visibility;
  readonly run: Handler<CommandInteraction>;
};

type CommandDefinition = {
  readonly name: string;
  readonly description: string;
  readonly options?: readonly APIApplicationCommandBasicOption[];
  readonly requires: Requirement;
} & (
  | Direct<CommandInteraction>
  | (Recorded & { readonly reply: Visibility })
  | Chosen
);

type ButtonDefinition = {
  readonly id: RouteId;
  readonly requires: Requirement;
} & (Direct<Routed<ButtonInteraction>> | Recorded);

type ModalDefinition = {
  readonly id: RouteId;
  readonly requires: Requirement;
} & (
  Direct<Routed<ModalInteraction>> | (Recorded & { readonly reply: Visibility })
);

type AutocompleteDefinition = {
  readonly command: string;
  readonly option: string;
  readonly requires: Requirement;
  readonly run: (ix: AutocompleteInteraction, app: App) => Promise<Choice[]>;
};

type GroupDefinition = { readonly name: string; readonly description: string };

export type CommandRoute = CommandDefinition & { readonly type: "command" };
export type ButtonRoute = ButtonDefinition & { readonly type: "button" };
export type ModalRoute = ModalDefinition & { readonly type: "modal" };
export type AutocompleteRoute = AutocompleteDefinition & {
  readonly type: "autocomplete";
};
export type CommandGroup = GroupDefinition & { readonly type: "group" };

export type Route =
  CommandRoute | ButtonRoute | ModalRoute | AutocompleteRoute | CommandGroup;

const SEGMENT = /^[-_a-z0-9]{1,32}$/;

function checkPath(name: string, maxDepth: number): string[] {
  const segments = name.split(" ");
  if (segments.length > maxDepth || !segments.every((s) => SEGMENT.test(s))) {
    throw new Error(`"${name}" is not a valid command path`);
  }
  return segments;
}

function checkRouteId(id: string): void {
  if (!isRouteId(id)) throw new Error(`"${id}" is not feature:action`);
}

export function command(definition: CommandDefinition): CommandRoute {
  checkPath(definition.name, 3);
  return { ...definition, type: "command" };
}

export function group(definition: GroupDefinition): CommandGroup {
  checkPath(definition.name, 2);
  return { ...definition, type: "group" };
}

export function button(definition: ButtonDefinition): ButtonRoute {
  checkRouteId(definition.id);
  return { ...definition, type: "button" };
}

export function modal(definition: ModalDefinition): ModalRoute {
  checkRouteId(definition.id);
  return { ...definition, type: "modal" };
}

export function autocomplete(
  definition: AutocompleteDefinition,
): AutocompleteRoute {
  checkPath(definition.command, 3);
  return { ...definition, type: "autocomplete" };
}

type CommandJson = RESTPostAPIChatInputApplicationCommandsJSONBody;

interface Branch {
  readonly name: string;
  readonly description: string;
  readonly subcommands: APIApplicationCommandSubcommandOption[];
  readonly groups: Map<string, Branch>;
}

export function commandJson(routes: readonly Route[]): CommandJson[] {
  const descriptions = new Map<string, string>();
  for (const route of routes) {
    if (route.type === "group") descriptions.set(route.name, route.description);
  }
  const branch = (path: string): Branch => {
    const description = descriptions.get(path);
    if (description === undefined) {
      throw new Error(`Command group "${path}" has no group() definition`);
    }
    return {
      name: path.split(" ").at(-1) ?? path,
      description,
      subcommands: [],
      groups: new Map(),
    };
  };
  const leaves = new Map<string, CommandJson>();
  const roots = new Map<string, Branch>();
  for (const route of routes) {
    if (route.type !== "command") continue;
    const [root = "", ...rest] = route.name.split(" ");
    const options = [...(route.options ?? [])];
    if (rest.length === 0) {
      leaves.set(root, {
        type: ApplicationCommandType.ChatInput,
        name: root,
        description: route.description,
        options,
      });
      continue;
    }
    let parent = roots.get(root) ?? branch(root);
    roots.set(root, parent);
    if (rest.length === 2) {
      const [groupName = ""] = rest;
      const child =
        parent.groups.get(groupName) ?? branch(`${root} ${groupName}`);
      parent.groups.set(groupName, child);
      parent = child;
    }
    parent.subcommands.push({
      type: ApplicationCommandOptionType.Subcommand,
      name: rest.at(-1) ?? "",
      description: route.description,
      options,
    });
  }
  const clash = [...leaves.keys()].find((name) => roots.has(name));
  if (clash !== undefined) {
    throw new Error(`"/${clash}" is both a command and a group`);
  }
  return [
    ...leaves.values(),
    ...[...roots.values()].map((root): CommandJson => ({
      type: ApplicationCommandType.ChatInput,
      name: root.name,
      description: root.description,
      options: [
        ...[...root.groups.values()].map((child) => ({
          type: ApplicationCommandOptionType.SubcommandGroup as const,
          name: child.name,
          description: child.description,
          options: child.subcommands,
        })),
        ...root.subcommands,
      ],
    })),
  ];
}

function isDev(route: Route): boolean {
  if (route.type === "button" || route.type === "modal") return false;
  const name = route.type === "autocomplete" ? route.command : route.name;
  return name.split(" ")[0] === "dev";
}

export const devAllowed = (
  route: Route,
  interactionGuildId: string | null,
  guilds: { readonly guildId: string; readonly devGuildId: string | undefined },
): boolean =>
  !isDev(route) ||
  (guilds.devGuildId === guilds.guildId &&
    interactionGuildId === guilds.devGuildId);

export function guildCommands(
  routes: readonly Route[],
  guilds: { readonly guildId: string; readonly devGuildId: string | undefined },
): CommandJson[] {
  const devGuild = guilds.devGuildId === guilds.guildId;
  return commandJson(devGuild ? routes : routes.filter((r) => !isDev(r)));
}
