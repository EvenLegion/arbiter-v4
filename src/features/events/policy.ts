import { choiceName } from "../../discord/message-parts.ts";
import type {
  actionStatus,
  eventSessionChannelKind,
  eventSessionMessageKind,
  eventSessionState,
} from "../../db/schema/index.ts";
import { EVENT_TIERS, MERIT_TYPES } from "../../../db/seed/reference.ts";
import { classify } from "../../actions/errors.ts";
import type { DiscordErrorKind, Member } from "../../discord/port.ts";

export type EventState = (typeof eventSessionState.enumValues)[number];
export type ChannelKind = (typeof eventSessionChannelKind.enumValues)[number];
export type MessageKind = (typeof eventSessionMessageKind.enumValues)[number];
type ActionStatus = (typeof actionStatus.enumValues)[number];

const TRANSITIONS: Readonly<Record<EventState, readonly EventState[]>> = {
  DRAFT: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["ENDED_PENDING_REVIEW"],
  ENDED_PENDING_REVIEW: ["FINALIZED_WITH_MERITS", "FINALIZED_NO_MERITS"],
  FINALIZED_WITH_MERITS: [],
  FINALIZED_NO_MERITS: [],
  CANCELLED: [],
};

export function canTransition(from: EventState, to: EventState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertEventTransition(from: EventState, to: EventState): void {
  if (!canTransition(from, to)) {
    throw new Error(`Event transition ${from} -> ${to} is not allowed`);
  }
}

export const RESERVING_STATES = ["DRAFT", "ACTIVE"] as const;

export const reservesChannel = (state: EventState) =>
  (RESERVING_STATES as readonly EventState[]).includes(state);

export const TRACKED_KINDS = ["PARENT_VC", "CHILD_VC"] as const;

export const SUMMARY_KINDS = [
  "TRACKING_SUMMARY",
  "TRACKING_SUMMARY_PARENT_VC",
] as const satisfies readonly MessageKind[];

export type SummaryKind = (typeof SUMMARY_KINDS)[number];

export type PostedKind = SummaryKind | "REVIEW";

export const PENDING_THREAD = "setup:";

export const pendingThreadId = (actionId: number) =>
  `${PENDING_THREAD}${actionId}`;

export function pendingActionId(threadId: string): number | null {
  if (!threadId.startsWith(PENDING_THREAD)) return null;
  const id = Number(threadId.slice(PENDING_THREAD.length));
  return Number.isSafeInteger(id) ? id : null;
}

const FINISHED: readonly ActionStatus[] = [
  "SUCCEEDED",
  "PARTIAL",
  "FAILED",
  "CANCELLED",
];

export const stillRunning = (status: ActionStatus | undefined) =>
  status !== undefined && !FINISHED.includes(status);

export interface Reservation {
  readonly state: EventState;
  readonly threadId: string;
  readonly summaryMessageId: string | null;
}

export function settingUp(holder: Reservation): number | null {
  if (holder.state !== "DRAFT") return null;
  const thread = pendingActionId(holder.threadId);
  if (thread !== null || holder.summaryMessageId === null) return thread;
  return pendingMessageOwner(holder.summaryMessageId);
}

export const SETUP_KIND = "event.setup";

export interface SetupRun {
  readonly kind: string;
  readonly status: ActionStatus;
}

export function holdsChannel(
  holder: Reservation,
  setup: SetupRun | undefined,
): boolean {
  if (settingUp(holder) === null) return true;
  if (setup === undefined) return false;
  return setup.kind !== SETUP_KIND || stillRunning(setup.status);
}

export const PENDING_MESSAGE = "pending:";

export const pendingMessageId = (actionId: number) =>
  `${PENDING_MESSAGE}${actionId}`;

export function pendingMessageOwner(messageId: string): number | null {
  if (!messageId.startsWith(PENDING_MESSAGE)) return null;
  const id = Number(messageId.slice(PENDING_MESSAGE.length));
  return Number.isSafeInteger(id) ? id : null;
}

export const threadName = (tierName: string, eventName: string) =>
  `${tierName} | ${eventName.slice(0, 64)}`;

export function reusableThread(
  candidates: readonly string[],
  name: string,
  events: readonly {
    readonly threadId: string;
    readonly name: string;
    readonly tierName: string;
  }[],
): string | null {
  const contested = events.some(
    (other) =>
      pendingActionId(other.threadId) !== null &&
      threadName(other.tierName, other.name) === name,
  );
  if (contested) return null;
  const saved = new Set(events.map((other) => other.threadId));
  return candidates.find((threadId) => !saved.has(threadId)) ?? null;
}

export const parentChannelName = (tierName: string, eventName: string) =>
  `${tierName} | ${eventName}`.slice(0, 100);

export const EXPECTED_DURATIONS = [
  { name: "1 hour", value: 60 },
  { name: "1.5 hours", value: 90 },
  { name: "2 hours", value: 120 },
  { name: "2.5 hours", value: 150 },
  { name: "3 hours", value: 180 },
] as const;

export const isExpectedDuration = (minutes: number) =>
  EXPECTED_DURATIONS.some((choice) => choice.value === minutes);

export const CHOICE_LIMIT = 25;

const newestFirst = (a: string, b: string) => {
  const left = BigInt(a);
  const right = BigInt(b);
  return left === right ? 0 : left > right ? -1 : 1;
};

export function channelChoices(
  channels: readonly { readonly id: string; readonly name: string }[],
  reserved: ReadonlySet<string>,
  typed: string,
): { name: string; value: string }[] {
  const query = typed.trim().toLowerCase();
  return channels
    .filter((c) => !reserved.has(c.id))
    .filter((c) => c.name.toLowerCase().includes(query))
    .toSorted((a, b) => newestFirst(a.id, b.id))
    .slice(0, CHOICE_LIMIT)
    .map((c) => ({ name: choiceName(c.name), value: c.id }));
}

export function childName(rename: string | undefined): string | null {
  const name = rename?.trim() ?? "";
  return name.length === 0 ? null : name.slice(0, 100);
}

export function runsTooLong(
  startedAt: Date | null,
  expectedMinutes: number | null,
  now: Date,
): boolean {
  if (startedAt === null) return false;
  const limitMinutes = 2 * (expectedMinutes ?? 0) + 60;
  return now.getTime() - startedAt.getTime() > limitMinutes * 60_000;
}

export const isDue = (lastTickAt: Date, now: Date, intervalSeconds: number) =>
  now.getTime() - lastTickAt.getTime() >= intervalSeconds * 1000;

export function voiceSnapshot(
  channels: readonly (readonly Member[] | null)[],
): Member[] {
  const present = new Map<string, Member>();
  for (const member of channels.flatMap((members) => members ?? [])) {
    if (!member.isBot) present.set(member.userId, member);
  }
  return [...present.values()];
}

export function definiteRefusal(error: unknown): DiscordErrorKind | null {
  const classified = classify(error);
  return classified.kind === "permanent" ? classified.discord : null;
}

const STRICT = /[!'()*]/g;

export const feedbackUrl = (template: string, eventName: string) =>
  template.replaceAll(
    "{event}",
    encodeURIComponent(eventName).replace(
      STRICT,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    ),
  );

export interface TierAmount {
  readonly code: string;
  readonly meritAmount: number;
}

export const OFFERED_TIERS: readonly TierAmount[] = EVENT_TIERS.map((tier) => ({
  code: tier.code,
  meritAmount:
    MERIT_TYPES.find((t) => t.code === tier.meritTypeCode)?.meritAmount ?? 0,
}));

export function tierDrift(
  offered: readonly TierAmount[],
  stored: readonly TierAmount[],
): string[] {
  const amounts = new Map(stored.map((t) => [t.code, t.meritAmount]));
  const codes = new Set(offered.map((t) => t.code));
  return [
    ...offered.filter((t) => amounts.get(t.code) !== t.meritAmount),
    ...stored.filter((t) => !codes.has(t.code)),
  ].map((t) => t.code);
}
