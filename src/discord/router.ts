import { ApplicationCommandOptionType } from "discord-api-types/v10";
import {
  classify,
  MaybeRecorded,
  RetryLater,
  UserError,
} from "../actions/errors.ts";
import type { App } from "../app.ts";
import { parseCustomId } from "./custom-id.ts";
import type {
  Actor,
  ButtonInteraction,
  Choice,
  CommandInteraction,
  Interaction,
  ModalInteraction,
} from "./interactions.ts";
import { DiscordError } from "./port.ts";
import {
  DEV_ONLY,
  failure,
  failureReason,
  LIST_BROKEN,
  LIST_UNAVAILABLE,
  NO_LONGER_ACTIVE,
  UNKNOWN_COMMAND,
  NOT_RECORDED,
  OTHER_GUILD,
  OTHER_GUILD_CONTROL,
  PICK_FROM_LIST,
  refusal,
  REPORTED,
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

const routeLabel = (ix: Interaction): string => {
  if (ix.type === "command" || ix.type === "autocomplete") {
    return `/${ix.command}`;
  }
  return parseCustomId(ix.customId)?.route ?? `unknown ${ix.type}`;
};

export function causeKind(error: unknown): string {
  if (error instanceof DiscordError) return error.kind;
  if (error instanceof MaybeRecorded) return "unconfirmed";
  const { kind } = classify(error);
  return kind === "transient" ? "database" : kind;
}

const KIND_TITLES = {
  command: "Command failed",
  button: "Button failed",
  modal: "Form failed",
  autocomplete: "Suggestions failed",
} as const;

export const UNAVAILABLE_TEXT = "(list unavailable)";

export const UNAVAILABLE_NUMBER = 0;

const NUMERIC: ReadonlySet<ApplicationCommandOptionType> = new Set([
  ApplicationCommandOptionType.Integer,
  ApplicationCommandOptionType.Number,
]);

const RETRYABLE = new Set(["transient", "rate_limited"]);

function unavailableChoice(
  route: CommandRoute | undefined,
  option: string,
  error: unknown,
): Choice {
  const type = route?.options?.find((o) => o.name === option)?.type;
  const numeric = type !== undefined && NUMERIC.has(type);
  return {
    name: RETRYABLE.has(classify(error).kind) ? LIST_UNAVAILABLE : LIST_BROKEN,
    value: numeric ? UNAVAILABLE_NUMBER : UNAVAILABLE_TEXT,
  };
}

function pickedUnavailable(
  route: CommandRoute,
  options: CommandInteraction["options"],
): boolean {
  return (route.options ?? []).some((option) => {
    if (!("autocomplete" in option) || !option.autocomplete) {
      return false;
    }
    const value = options[option.name];
    const sentinel = NUMERIC.has(option.type)
      ? UNAVAILABLE_NUMBER
      : UNAVAILABLE_TEXT;
    return value === sentinel;
  });
}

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

export const AUTOCOMPLETE_DEADLINE_MS = 2_500;

async function within<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new RetryLater(`Suggestion list took over ${milliseconds} ms`));
    }, milliseconds);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const ephemeral = (visibility: Visibility) => ({
  ephemeral: visibility === "ephemeral",
});

async function answerUnknown(ix: Interaction): Promise<void> {
  await delay(UNKNOWN_ROUTE_DELAY_MS);
  if (ix.type === "autocomplete") return ix.respond([]);
  const content = ix.type === "command" ? UNKNOWN_COMMAND : NO_LONGER_ACTIVE;
  return ix.reply({ content, ephemeral: true });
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
      const content = ix.type === "command" ? OTHER_GUILD : OTHER_GUILD_CONTROL;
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
        return ix.respond(
          await within(route.run(ix, app), AUTOCOMPLETE_DEADLINE_MS),
        );
      }
      case "command": {
        const route = table.commands.get(ix.command);
        if (route === undefined) return answerUnknown(ix);
        if (!devAllowed(route, ix.guildId, app.config)) {
          return ix.reply({ content: DEV_ONLY, ephemeral: true });
        }
        if (!(await allowed(ix, route.requires))) return;
        if (pickedUnavailable(route, ix.options)) {
          return ix.reply({ content: PICK_FROM_LIST, ephemeral: true });
        }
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
    const refused = error instanceof UserError;
    const unconfirmed = error instanceof MaybeRecorded;
    const unexpected = !refused || unconfirmed;
    if (unexpected) app.log.error({ err: error, ref }, "Interaction failed");
    const posting = app.incidents.status();
    const told =
      unexpected && posting.configured && posting.suspendedSince === null;
    const tail = ` (ref ${ref})`;
    const said = recording && !refused ? NOT_RECORDED : failure(error, ref);
    const content = told
      ? `${said.replace(tail, "")} ${REPORTED}${tail}`
      : said;
    let undelivered: unknown;
    try {
      if (ix.type === "autocomplete") {
        if (ack.state === "none") {
          const route = table.commands.get(ix.command);
          await ix.respond([unavailableChoice(route, ix.focused.name, error)]);
        }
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
      undelivered = replyError;
    }
    if (!unexpected && undelivered === undefined) return;
    if (ix.type === "autocomplete" && error instanceof RetryLater) return;
    const route = routeLabel(ix);
    const autocomplete = ix.type === "autocomplete";
    const cause = causeKind(unexpected ? error : undelivered);
    const done = unconfirmed
      ? "It may have been recorded; check `/staff actions list` before anyone tries again."
      : recording
        ? "Nothing was recorded."
        : "Nothing was changed.";
    const reached =
      undelivered === undefined
        ? " The caller saw this reference."
        : " The caller was not told: my reply to them failed too.";
    app.incidents.report({
      key: autocomplete
        ? `autocomplete:${route}`
        : `interaction:${route}:${unexpected ? cause : `reply:${cause}`}`,
      severity: autocomplete ? "warning" : "error",
      title: `${unexpected ? (recording ? "Could not record" : KIND_TITLES[ix.type]) : "Could not answer"} · ${route}`,
      triggeredBy: `<@${ix.actor.userId}>`,
      ref,
      cause: unexpected
        ? failureReason(error)
        : `The refusal "${failureReason(error)}" could not be sent: ${failureReason(undelivered)}`,
      todo: `${done}${reached}`,
    });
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
