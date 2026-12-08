import { UserError } from "../actions/errors.ts";
import type { App } from "../app.ts";
import { parseCustomId } from "./custom-id.ts";
import type {
  Actor,
  ButtonInteraction,
  CommandInteraction,
  Interaction,
  ModalInteraction,
} from "./interactions.ts";
import { DiscordError } from "./port.ts";
import {
  DEV_ONLY,
  failure,
  NO_LONGER_ACTIVE,
  NOT_RECORDED,
  OTHER_GUILD,
  refusal,
} from "./replies.ts";
import type {
  ActionRef,
  AutocompleteRoute,
  ButtonRoute,
  CommandRoute,
  ModalRoute,
  Requirement,
  Route,
  Routed,
  Visibility,
} from "./routes.ts";
import { devAllowed } from "./routes.ts";

export const UNKNOWN_ROUTE_DELAY_MS = 1500;

export type Authorize = (actor: Actor, requirement: Requirement) => boolean;

export type ActionInteraction =
  CommandInteraction | Routed<ButtonInteraction> | Routed<ModalInteraction>;

export type RecordAction = (
  ix: ActionInteraction,
  action: ActionRef,
) => Promise<void>;

export interface Router {
  ingress(ix: Interaction): Promise<void>;
}

type AckState = "none" | "deferred" | "replied" | "lost";

type Stage = { recording: boolean };

const ACKNOWLEDGEMENTS = {
  reply: "replied",
  deferReply: "deferred",
  deferUpdate: "replied",
  update: "replied",
  showModal: "replied",
  respond: "replied",
} as const;

const answeredElsewhere = (error: unknown) =>
  error instanceof DiscordError &&
  (error.kind === "already_acknowledged" || error.kind === "token_expired");

function tracked<I extends Interaction>(ix: I, ack: { state: AckState }): I {
  const copy: I = { ...ix };
  for (const [method, next] of Object.entries(ACKNOWLEDGEMENTS)) {
    const original: unknown = Reflect.get(ix, method);
    if (typeof original !== "function") continue;
    Reflect.set(copy, method, async (...args: unknown[]) => {
      try {
        await Promise.resolve(Reflect.apply(original, ix, args));
        ack.state = next;
      } catch (error) {
        if (ack.state === "none" && answeredElsewhere(error)) {
          ack.state = "lost";
        }
        throw error;
      }
    });
  }
  return copy;
}

interface Table {
  readonly commands: Map<string, CommandRoute>;
  readonly buttons: Map<string, ButtonRoute>;
  readonly modals: Map<string, ModalRoute>;
  readonly autocompletes: Map<string, AutocompleteRoute>;
}

function add<R>(map: Map<string, R>, key: string, route: R): void {
  if (map.has(key)) throw new Error(`Two routes are defined for ${key}`);
  map.set(key, route);
}

function routeTable(routes: readonly Route[]): Table {
  const table: Table = {
    commands: new Map(),
    buttons: new Map(),
    modals: new Map(),
    autocompletes: new Map(),
  };
  for (const route of routes) {
    if (route.type === "command") add(table.commands, route.name, route);
    if (route.type === "button") add(table.buttons, route.id, route);
    if (route.type === "modal") add(table.modals, route.id, route);
    if (route.type === "autocomplete") {
      add(table.autocompletes, `${route.command} ${route.option}`, route);
    }
  }
  return table;
}

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const ephemeral = (visibility: Visibility) => ({
  ephemeral: visibility === "ephemeral",
});

async function answerUnknown(ix: Interaction): Promise<void> {
  await delay(UNKNOWN_ROUTE_DELAY_MS);
  if (ix.type === "autocomplete") return ix.respond([]);
  return ix.reply({ content: NO_LONGER_ACTIVE, ephemeral: true });
}

export function createRouter(options: {
  app: App;
  routes: readonly Route[];
  authorize: Authorize;
  recordAction: RecordAction;
}): Router {
  const { app, authorize, recordAction } = options;
  const table = routeTable(options.routes);

  async function allowed(
    ix: ActionInteraction,
    requirement: Requirement,
  ): Promise<boolean> {
    if (authorize(ix.actor, requirement)) return true;
    await ix.reply({ content: refusal(requirement), ephemeral: true });
    return false;
  }

  async function record(
    ix: ActionInteraction,
    action: ActionRef,
    acknowledge: () => Promise<void>,
    stage: Stage,
  ): Promise<void> {
    await acknowledge();
    stage.recording = true;
    await recordAction(ix, action);
  }

  async function dispatch(ix: Interaction, stage: Stage): Promise<void> {
    if (ix.guildId !== app.config.guildId) {
      if (ix.type === "autocomplete") return ix.respond([]);
      const content = ix.type === "command" ? OTHER_GUILD : NO_LONGER_ACTIVE;
      return ix.reply({ content, ephemeral: true });
    }
    switch (ix.type) {
      case "autocomplete": {
        const route = table.autocompletes.get(
          `${ix.command} ${ix.focused.name}`,
        );
        if (route === undefined) return answerUnknown(ix);
        if (!devAllowed(route, ix.guildId, app.config)) return ix.respond([]);
        if (!authorize(ix.actor, route.requires)) return ix.respond([]);
        return ix.respond(await route.run(ix, app));
      }
      case "command": {
        const route = table.commands.get(ix.command);
        if (route === undefined) return answerUnknown(ix);
        if (!devAllowed(route, ix.guildId, app.config)) {
          return ix.reply({ content: DEV_ONLY, ephemeral: true });
        }
        if (!(await allowed(ix, route.requires))) return;
        if (route.kind === "choose") {
          const chosen = route.choose(ix.options);
          if (chosen === null) return route.run(ix, app);
          const acknowledge = () => ix.deferReply(ephemeral(route.reply));
          return record(ix, chosen, acknowledge, stage);
        }
        if (route.kind !== "action") return route.run(ix, app);
        const acknowledge = () => ix.deferReply(ephemeral(route.reply));
        return record(ix, route.action, acknowledge, stage);
      }
      case "button": {
        const parsed = parseCustomId(ix.customId);
        const route = parsed && table.buttons.get(parsed.route);
        if (!parsed || !route) return answerUnknown(ix);
        const routed = { ...ix, args: parsed.args };
        if (!(await allowed(routed, route.requires))) return;
        if (route.kind !== "action") return route.run(routed, app);
        const acknowledge = () => routed.deferUpdate();
        return record(routed, route.action, acknowledge, stage);
      }
      case "modal": {
        const parsed = parseCustomId(ix.customId);
        const route = parsed && table.modals.get(parsed.route);
        if (!parsed || !route) return answerUnknown(ix);
        const routed = { ...ix, args: parsed.args };
        if (!(await allowed(routed, route.requires))) return;
        if (route.kind !== "action") return route.run(routed, app);
        const acknowledge = () => routed.deferReply(ephemeral(route.reply));
        return record(routed, route.action, acknowledge, stage);
      }
    }
  }

  async function answerFailure(
    ix: Interaction,
    ack: { state: AckState },
    error: unknown,
    recording: boolean,
  ): Promise<void> {
    const ref = ix.id;
    if (ack.state === "lost") {
      const expired =
        error instanceof DiscordError && error.kind === "token_expired";
      app.log[expired ? "warn" : "info"](
        { err: error, ref },
        "Interaction answered elsewhere or expired; dropped",
      );
      return;
    }
    if (!(error instanceof UserError)) {
      app.log.error({ err: error, ref }, "Interaction failed");
    }
    const content =
      recording && !(error instanceof UserError)
        ? NOT_RECORDED
        : failure(error, ref);
    try {
      if (ix.type === "autocomplete") {
        if (ack.state === "none") await ix.respond([]);
      } else if (ack.state === "none") {
        await ix.reply({ content, ephemeral: true });
      } else if (ack.state === "deferred") {
        await app.discord.editReply(ix.token, { content });
      } else {
        await app.discord.followUp(ix.token, { content }, { ephemeral: true });
      }
    } catch (replyError) {
      if (answeredElsewhere(replyError)) {
        app.log.info(
          { err: replyError, ref },
          "Interaction answered elsewhere or expired; failure not delivered",
        );
        return;
      }
      app.log.error(
        { err: replyError, ref },
        "The failure reply was not delivered",
      );
    }
  }

  return {
    async ingress(raw) {
      const ack = { state: "none" as AckState };
      const stage = { recording: false };
      const ix = tracked(raw, ack);
      try {
        await dispatch(ix, stage);
        if (ack.state === "none") throw new Error("The route sent no response");
      } catch (error) {
        await answerFailure(ix, ack, error, stage.recording);
      }
    },
  };
}
