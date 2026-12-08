import { classify, UserError } from "../actions/errors.ts";
import { DiscordError, type DiscordErrorKind } from "./port.ts";
import type { Requirement } from "./routes.ts";

export const NO_LONGER_ACTIVE = "This control is no longer active.";

export const OTHER_GUILD =
  "This command can only be used in the Even Legion server.";

export const DEV_ONLY =
  "`/dev` commands run only in the dev guild. Nothing was changed.";

export const LIST_UNAVAILABLE =
  "Could not load the list. Try again in a moment.";

export const PICK_FROM_LIST =
  "Pick a value from the list. Nothing was changed.";

export const NOT_RECORDED = "Not recorded, nothing was changed. Try again.";

const REFUSALS: Record<Requirement, string> = {
  member: "Only members of this server can perform this action.",
  staff: "Only staff members can perform this action.",
  eventOperator:
    "Only staff members, Centurions or Optios can perform this action.",
};

const DISCORD_FAILURES: Record<DiscordErrorKind, string> = {
  permission: "I am missing a Discord permission for that.",
  unknown_member: "That member is no longer in the server.",
  unknown_channel: "That channel no longer exists.",
  unknown_message: "That message no longer exists.",
  cannot_dm: "That member does not accept direct messages.",
  invalid: "Discord rejected the request.",
  rate_limited: "Discord is limiting how fast I can work. Try again shortly.",
  unavailable: "Discord is not responding. Try again shortly.",
  token_expired: "This interaction has expired. Run the command again.",
  already_acknowledged: "This interaction was already answered.",
};

export function refusal(requirement: Requirement): string {
  return REFUSALS[requirement];
}

export function discordReason(kind: DiscordErrorKind): string {
  return DISCORD_FAILURES[kind];
}

export function discordKindOf(reason: string): string | undefined {
  return Object.entries(DISCORD_FAILURES).find(
    ([, text]) => text === reason,
  )?.[0];
}

export function failure(error: unknown, ref: string): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof DiscordError) {
    return `${DISCORD_FAILURES[error.kind]} Nothing was changed. (ref ${ref})`;
  }
  if (classify(error).kind === "transient") {
    return `My database did not respond. Nothing was changed. Try again in a minute. (ref ${ref})`;
  }
  return `I hit a bug and could not do that. Nothing was changed. (ref ${ref})`;
}
