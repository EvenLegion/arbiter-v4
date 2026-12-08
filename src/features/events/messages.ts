import { classify, RetryLater } from "../../actions/errors.ts";
import type { ActionContext } from "../../actions/steps.ts";
import { DiscordError, type Message } from "../../discord/port.ts";
import {
  actionStatus,
  claimMessage,
  saveMessageId,
  takeOverMessage,
} from "./message-refs.ts";
import {
  pendingMessageId,
  pendingMessageOwner,
  stillRunning,
  type PostedKind,
  type SummaryKind,
} from "./policy.ts";
import { loadEvent, type EventView, type MessageRef } from "./store.ts";
import { summaryFooter, summaryView } from "./view.ts";

type Context = Pick<ActionContext, "db" | "discord" | "action">;

const ROUNDS = 3;

const RANK = { bug: 0, transient: 0, user: 0, rate_limited: 1, permanent: 2 };

const worstOf = (failures: readonly unknown[]): unknown =>
  failures.toSorted(
    (a, b) => RANK[classify(a).kind] - RANK[classify(b).kind],
  )[0];

const NONCE: Readonly<Record<PostedKind, string>> = {
  TRACKING_SUMMARY: "st",
  TRACKING_SUMMARY_PARENT_VC: "sv",
  REVIEW: "rv",
};

export interface Target {
  readonly eventId: number;
  readonly kind: PostedKind;
  readonly channelId: string;
  readonly footer: string;
}

export interface Placement {
  readonly target: Target;
  readonly stored: MessageRef | undefined;
  readonly message: Message;
}

function summaryTargets(
  view: EventView,
  only: readonly SummaryKind[] | undefined,
): Target[] {
  const parent = view.channels.find((c) => c.kind === "PARENT_VC");
  const all = [
    { kind: "TRACKING_SUMMARY", channelId: view.threadId },
    { kind: "TRACKING_SUMMARY_PARENT_VC", channelId: parent?.channelId },
  ] as const;
  return all.flatMap(({ kind, channelId }) =>
    channelId === null ||
    channelId === undefined ||
    (only !== undefined && !only.includes(kind))
      ? []
      : [{ eventId: view.id, kind, channelId, footer: summaryFooter(view.id) }],
  );
}

export async function load(ctx: Context, eventId: number): Promise<EventView> {
  const view = await loadEvent(ctx.db, eventId);
  if (view === undefined) throw new Error(`Event ${eventId} does not exist`);
  return view;
}

async function edited(
  ctx: Context,
  stored: MessageRef,
  message: Message,
): Promise<boolean> {
  try {
    await ctx.discord.editMessage(stored.channelId, stored.messageId, message);
    return true;
  } catch (error) {
    if (error instanceof DiscordError && error.kind === "unknown_message") {
      return false;
    }
    throw error;
  }
}

async function syncMessage(
  ctx: Context,
  target: Target,
  stored: MessageRef | undefined,
  message: Message,
): Promise<boolean> {
  const claim = pendingMessageId(ctx.action.id);
  const current = stored ?? (await claimMessage(ctx.db, target, claim));
  const fresh = stored === undefined && current.messageId === claim;
  if (current.messageId !== claim) {
    const owner = pendingMessageOwner(current.messageId);
    if (owner === null && (await edited(ctx, current, message))) return true;
    if (owner !== null && stillRunning(await actionStatus(ctx.db, owner))) {
      return false;
    }
    const { messageId } = current;
    if (!(await takeOverMessage(ctx.db, target, messageId, claim))) {
      return false;
    }
  }
  const found = fresh
    ? null
    : await ctx.discord.findMessage(target.channelId, target.footer);
  if (found !== null) {
    await saveMessageId(ctx.db, target, claim, found.messageId);
    await ctx.discord.editMessage(target.channelId, found.messageId, message);
    return true;
  }
  const nonce = `${ctx.action.id}:${NONCE[target.kind]}`;
  const sent = await ctx.discord.sendMessage(target.channelId, message, {
    nonce,
  });
  await saveMessageId(ctx.db, target, claim, sent.messageId);
  return true;
}

export async function settleMessages<V>(
  ctx: Context,
  eventId: number,
  read: () => Promise<V>,
  place: (view: V) => readonly Placement[],
  first?: V,
): Promise<V> {
  let view = first ?? (await read());
  for (let round = 0; round < ROUNDS; round += 1) {
    const placed = place(view);
    const failures: unknown[] = [];
    for (const { target, stored, message } of placed) {
      try {
        if (await syncMessage(ctx, target, stored, message)) continue;
        failures.push(
          new RetryLater(
            `Event ${eventId}'s ${target.kind} is being posted by another action`,
          ),
        );
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw worstOf(failures);
    const after = await read();
    const shown = (list: readonly Placement[]) =>
      JSON.stringify(list.map((p) => [p.target, p.message]));
    if (shown(place(after)) === shown(placed)) return after;
    view = after;
  }
  throw new Error(
    `Event ${eventId} kept changing while its messages were synced`,
  );
}

export function syncEventMessages(
  ctx: Context,
  eventId: number,
  options: {
    readonly only?: readonly SummaryKind[];
    readonly view?: EventView | undefined;
  } = {},
): Promise<EventView> {
  return settleMessages(
    ctx,
    eventId,
    () => load(ctx, eventId),
    (view) =>
      summaryTargets(view, options.only).map((target) => ({
        target,
        stored: view.messages.find((m) => m.kind === target.kind),
        message: summaryView(view),
      })),
    options.view,
  );
}

export async function postTimeline(
  ctx: Context,
  eventId: number,
  message: Message,
  known?: EventView,
  tag: "tl" | "fb" = "tl",
): Promise<void> {
  const view = known ?? (await load(ctx, eventId));
  const thread = tag === "tl" ? view.threadId : null;
  const tracked = view.channels
    .filter((c) => c.kind === "PARENT_VC" || c.kind === "CHILD_VC")
    .map((c) => c.channelId);
  const channels = [
    ...new Set([...(thread === null ? [] : [thread]), ...tracked]),
  ];
  const failures: unknown[] = [];
  for (const [index, channelId] of channels.entries()) {
    const nonce = `${ctx.action.id}:${tag}${index}`;
    try {
      await ctx.discord.sendMessage(channelId, message, { nonce });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 0) return;
  const worst = worstOf(failures);
  const partial = failures.length < channels.length;
  if (!partial || classify(worst).kind !== "rate_limited") throw worst;
  throw new DiscordError(
    "unavailable",
    `Timeline sent to ${channels.length - failures.length} of ${channels.length} channels`,
    { cause: worst },
  );
}
