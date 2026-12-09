import type { Refusal } from "../../actions/errors.ts";
export const AWARDS_PER_PAGE = 5;

export interface Reader {
  readonly userId: string;
  readonly staff: boolean;
}

export function mayReadHistory(reader: Reader, targetUserId: string): boolean {
  return reader.staff || reader.userId === targetUserId;
}

export interface PageRequest {
  readonly targetUserId: string;
  readonly page: number;
}

const DISCORD_ID = /^\d{17,20}$/;

export function pageRequest(args: readonly string[]): PageRequest | null {
  const [targetUserId = "", rawPage = ""] = args;
  const page = Number(rawPage);
  if (!DISCORD_ID.test(targetUserId) || !Number.isInteger(page)) return null;
  return { targetUserId, page };
}

export function pageCount(awards: number): number {
  return Math.max(1, Math.ceil(awards / AWARDS_PER_PAGE));
}

export function historyPage(requested: number, pages: number): number {
  if (!Number.isInteger(requested)) return 1;
  return Math.min(Math.max(1, requested), pages);
}

export const EVENT_LINK_DAYS = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

export const eventLinkSince = (now: Date): Date =>
  new Date(now.getTime() - EVENT_LINK_DAYS * DAY_MS);

export const GIVE_REFUSALS = {
  actor: [
    "Could not find your member record in this server.",
    "If you just joined, wait a minute and try again.",
  ],
  target: [
    "Selected member was not found in this server.",
    "Pick a member from the list.",
  ],
  bot: ["Merits cannot be given to a bot.", "Pick a human member."],
  type: ["Invalid merit type.", "Please select one of the provided options."],
  manual: [
    "Selected merit type can only be awarded through event finalization.",
    "Pick another merit type, or submit the event with merits.",
  ],
  event: [
    "Selected event was not found.",
    "Pick an event from the list, or leave `event` empty.",
  ],
  stale: [
    `Selected event is older than ${EVENT_LINK_DAYS} days and cannot be linked for this command.`,
    "Leave `event` empty, or pick a newer one.",
  ],
} as const satisfies Record<string, Refusal>;

export interface GiveRequest<M, T, E> {
  readonly actor: M | null;
  readonly target: M | null;
  readonly type: T | null;
  readonly event: E | null | undefined;
  readonly now: Date;
}

export type GiveCheck<M, T, E> =
  | { readonly refusal: Refusal }
  | {
      readonly refusal: null;
      readonly actor: M;
      readonly target: M;
      readonly type: T;
      readonly event: E | null;
    };

export function checkGive<
  M extends { readonly isBot: boolean },
  T extends { readonly isManualAwardable: boolean },
  E extends { readonly createdAt: Date },
>(request: GiveRequest<M, T, E>): GiveCheck<M, T, E> {
  const { actor, target, type, event, now } = request;
  if (actor === null) return { refusal: GIVE_REFUSALS.actor };
  if (target === null) return { refusal: GIVE_REFUSALS.target };
  if (target.isBot) return { refusal: GIVE_REFUSALS.bot };
  if (type === null) return { refusal: GIVE_REFUSALS.type };
  if (!type.isManualAwardable) return { refusal: GIVE_REFUSALS.manual };
  if (event === null) return { refusal: GIVE_REFUSALS.event };
  if (event !== undefined && event.createdAt < eventLinkSince(now)) {
    return { refusal: GIVE_REFUSALS.stale };
  }
  return { refusal: null, actor, target, type, event: event ?? null };
}

export function daysAgoLabel(createdAt: Date, now: Date): string {
  const days = Math.floor((now.getTime() - createdAt.getTime()) / DAY_MS);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return `${days} days ago`;
}

export const signed = (points: number): string =>
  points >= 0 ? `+${points}` : `${points}`;
