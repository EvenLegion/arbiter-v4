import type { ActionContext, StepOptions } from "../../actions/steps.ts";
import type { Message } from "../../discord/port.ts";
import { BOTH, load, postLine, syncSummary, type Context } from "./messages.ts";
import type { EventState, SummaryKind } from "./policy.ts";
import { loadEvent, type EventView } from "./store.ts";
import {
  FEEDBACK_REMEDY,
  NOTICE_REMEDY,
  resyncRemedy,
  summaryRemedy,
  THREAD_REMEDY,
  TIMELINE_REMEDY,
} from "./view.ts";

type ThreadContext = Context & Pick<ActionContext, "step">;

const LIVE: readonly EventState[] = ["DRAFT", "ACTIVE"];

export type SummaryStep = "updated" | "resync" | "thread" | "voice";

interface SummarySpec {
  readonly step: string;
  readonly label: string;
  readonly copies: (view: EventView) => readonly SummaryKind[];
  readonly remedy?: (eventId: number) => string;
  readonly reuse?: true;
  readonly copiesFromSeed?: true;
  readonly stores?: true;
}

const SUMMARY: Readonly<Record<SummaryStep, SummarySpec>> = {
  updated: {
    step: "summary",
    label: "Summary updated",
    copies: () => BOTH,
    remedy: summaryRemedy,
  },
  resync: {
    step: "summary",
    label: "Summary updated",
    copies: (view) => (LIVE.includes(view.state) ? BOTH : ["TRACKING_SUMMARY"]),
    remedy: resyncRemedy,
    copiesFromSeed: true,
    stores: true,
  },
  thread: {
    step: "summary",
    label: "Summary posted in the thread",
    copies: () => ["TRACKING_SUMMARY"],
  },
  voice: {
    step: "voice-summary",
    label: "Summary posted in the voice channel's chat",
    copies: () => ["TRACKING_SUMMARY_PARENT_VC"],
    remedy: summaryRemedy,
    reuse: true,
  },
};

const threadOf = (view: EventView): string[] =>
  view.threadId === null ? [] : [view.threadId];

const voiceChats = (view: EventView): string[] =>
  view.channels
    .filter((c) => c.kind === "PARENT_VC" || c.kind === "CHILD_VC")
    .map((c) => c.channelId);

const parentOf = (view: EventView): string | null =>
  view.channels.find((c) => c.kind === "PARENT_VC")?.channelId ?? null;

export type LineKind = "opened" | "timeline" | "feedback" | "host" | "audit";

interface LineSpec {
  readonly direct?: true;
  readonly step: string;
  readonly label: string;
  readonly remedy: string;
  readonly places: (view: EventView) => readonly string[];
  readonly nonce: (index: number) => string;
}

const LINES: Readonly<Record<LineKind, LineSpec>> = {
  opened: {
    direct: true,
    step: "timeline",
    label: "Timeline line posted",
    remedy: THREAD_REMEDY,
    places: threadOf,
    nonce: () => "tl",
  },
  timeline: {
    step: "timeline",
    label: "Timeline line posted",
    remedy: TIMELINE_REMEDY,
    places: (view) => [...new Set([...threadOf(view), ...voiceChats(view)])],
    nonce: (index) => `tl${index}`,
  },
  feedback: {
    step: "feedback",
    label: "Feedback form posted",
    remedy: FEEDBACK_REMEDY,
    places: (view) => [...new Set(voiceChats(view))],
    nonce: (index) => `fb${index}`,
  },
  host: {
    step: "host",
    label: "Host line posted",
    remedy: THREAD_REMEDY,
    places: threadOf,
    nonce: () => "hm",
  },
  audit: {
    direct: true,
    step: "audit",
    label: "Audit line posted",
    remedy: THREAD_REMEDY,
    places: threadOf,
    nonce: () => "audit",
  },
};

const NOTICES = [
  ["thread", "Notice posted in the thread"],
  ["child", "Notice posted in the sub channel"],
  ["parent", "Notice posted in the Main channel"],
] as const;

const once = (spec: { label: string; remedy: string }): StepOptions => ({
  label: spec.label,
  mode: "once",
  required: false,
  remedy: spec.remedy,
});

export interface TrackingThread {
  readonly view: () => Promise<EventView>;
  readonly summary: (as?: SummaryStep) => Promise<void>;
  readonly post: (
    line: LineKind,
    message: Message | ((view: EventView) => Message),
  ) => Promise<void>;
  readonly notice: (
    child: string,
    message: (parentId: string | null) => Message,
  ) => Promise<string | null>;
}

export interface Known {
  readonly view?: EventView;
  readonly threadId?: string;
}

export function trackingThread(
  ctx: ThreadContext,
  eventId: number,
  seed: Known = {},
): TrackingThread {
  let known = seed.view;
  const view = async () => known ?? (await load(ctx, eventId));
  return {
    view,
    async summary(as = "updated") {
      const spec = SUMMARY[as];
      const options: StepOptions =
        spec.remedy === undefined
          ? { label: spec.label }
          : {
              label: spec.label,
              required: false,
              remedy: spec.remedy(eventId),
            };
      await ctx.step(
        spec.step,
        async () => {
          const only =
            spec.copiesFromSeed === true
              ? spec.copies(await view())
              : undefined;
          const settled = await syncSummary(
            ctx,
            eventId,
            only === undefined ? spec.copies : () => only,
            spec.reuse === true ? known : undefined,
          );
          known = settled;
          return spec.stores === true ? settled : undefined;
        },
        options,
      );
    },
    async post(line, message) {
      const spec = LINES[line];
      if (spec.direct === true) {
        const { threadId } = seed;
        if (threadId === undefined || typeof message === "function") {
          throw new Error(`The ${line} line needs a known thread and message`);
        }
        await ctx.step(
          spec.step,
          () =>
            ctx.discord.sendMessage(threadId, message, {
              nonce: `${ctx.action.id}:${spec.nonce(0)}`,
            }),
          once(spec),
        );
        return;
      }
      await ctx.step(
        spec.step,
        async () => {
          const shown = await view();
          const text = typeof message === "function" ? message(shown) : message;
          await postLine(ctx, spec.places(shown), text, spec.nonce);
        },
        once(spec),
      );
    },
    async notice(child, message) {
      const shown = known ?? (await loadEvent(ctx.db, eventId));
      const parent = shown === undefined ? null : parentOf(shown);
      const places = { thread: shown?.threadId ?? null, child, parent };
      for (const [key, label] of NOTICES) {
        const channelId = places[key];
        if (channelId === null) continue;
        await ctx.step(
          `notice-${key}`,
          () =>
            ctx.discord.sendMessage(channelId, message(parent), {
              nonce: `${ctx.action.id}:n${key}`,
            }),
          once({ label, remedy: NOTICE_REMEDY }),
        );
      }
      return parent;
    },
  };
}
