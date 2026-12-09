import { classify, UserError, type Refusal } from "../actions/errors.ts";
import { DiscordError, type DiscordErrorKind } from "./port.ts";
import type { Requirement } from "./routes.ts";

export const STALE_CONTROL: Refusal = [
  "This button is out of date.",
  "Run the command again to get a current one.",
];

export const NO_LONGER_ACTIVE = STALE_CONTROL.join(" ");

export const UNKNOWN_COMMAND =
  "I do not know this command any more. It may have been removed in an update. Restart Discord to refresh the command list.";

export const OTHER_GUILD =
  "This command can only be used in the Even Legion server.";

export const OTHER_GUILD_CONTROL = "This only works in the Even Legion server.";

export const DEV_ONLY =
  "`/dev` commands run only in the dev guild. Nothing was changed.";

export const LIST_UNAVAILABLE =
  "Could not load the list. Try again in a moment.";

export const LIST_BROKEN =
  "Could not load the list, and trying again will not help. Staff can find why in the log.";

export const PICK_FROM_LIST =
  "Pick a value from the list. Nothing was changed.";

export const NOT_RECORDED = "Not recorded, nothing was changed. Try again.";

export const REPORTED = "I reported it to staff.";

const REFUSALS: Record<Requirement, string> = {
  member: "Only members of this server can perform this action.",
  staff: "Only staff members can perform this action.",
  eventOperator:
    "Only staff members, Centurions or Optios can perform this action.",
  legionnaire: "Only Legionnaires can select a division.",
};

const DISCORD_FAILURES: Record<DiscordErrorKind, string> = {
  permission: "I am missing a Discord permission for that.",
  unknown_member: "That member is no longer in the server.",
  unknown_channel: "That channel no longer exists.",
  unknown_message: "That message no longer exists.",
  cannot_dm: "That member does not accept direct messages.",
  invalid: "Discord refused that request.",
  rate_limited: "Discord is limiting how fast I can work.",
  unavailable: "Discord is not responding.",
  token_expired: "This interaction has expired.",
  already_acknowledged: "This interaction was already answered.",
};

const TRY_LATER = "Try again in a minute.";

const DISCORD_NEXT: Partial<Record<DiscordErrorKind, string>> = {
  rate_limited: TRY_LATER,
  unavailable: TRY_LATER,
  token_expired: "Run the command again.",
};

export function refusal(requirement: Requirement): string {
  return REFUSALS[requirement];
}

export function discordReason(kind: DiscordErrorKind): string {
  return DISCORD_FAILURES[kind];
}

const EARLIER_REASONS: Record<string, DiscordErrorKind> = {
  "Discord rejected the request.": "invalid",
  "Discord is limiting how fast I can work. Try again shortly.": "rate_limited",
  "Discord is not responding. Try again shortly.": "unavailable",
  "This interaction has expired. Run the command again.": "token_expired",
};

export function discordKindOf(reason: string): string | undefined {
  return (
    Object.entries(DISCORD_FAILURES).find(([, text]) => text === reason)?.[0] ??
    EARLIER_REASONS[reason]
  );
}

export function failureReason(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (error instanceof DiscordError) {
    if (error.kind === "invalid") {
      return "Discord refused that request, so nothing was changed.";
    }
    const next = DISCORD_NEXT[error.kind];
    const then = next === undefined ? "" : ` ${next}`;
    return `${DISCORD_FAILURES[error.kind]} Nothing was changed.${then}`;
  }
  if (classify(error).kind === "transient") {
    return `My database did not respond. Nothing was changed. ${TRY_LATER}`;
  }
  return "I hit a bug and could not do that. Nothing was changed.";
}

export function failure(error: unknown, ref: string): string {
  const reason = failureReason(error);
  return error instanceof UserError ? reason : `${reason} (ref ${ref})`;
}
