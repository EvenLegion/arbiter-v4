import type { Clock } from "../clock.ts";
import type { Log } from "../log.ts";
import { type Discord, DiscordError, type Priority } from "./port.ts";

export const LIMITS = {
  inFlight: 8,
  backgroundInFlight: 2,
  backgroundStartsPerSecond: 4,
  longestWaitMs: 5_000,
  invalidResponses: 300,
  invalidWindowMs: 60_000,
  invalidPauseMs: 5 * 60_000,
} as const;

export interface Paused {
  readonly until: Date;
  readonly refused: number;
  readonly commonest: number;
}

interface Entry {
  readonly settle: () => Promise<void>;
  readonly reject: (error: unknown) => void;
}

function commonest(statuses: readonly number[]): number {
  const counts = new Map<number, number>();
  for (const status of statuses) {
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  let best = 0;
  let most = 0;
  for (const [status, count] of counts) {
    if (count > most) [best, most] = [status, count];
  }
  return best;
}

export class OutboundQueue {
  private readonly clock: Clock;
  private readonly log: Log;
  private readonly waiting: Record<Priority, Entry[]> = {
    interactive: [],
    background: [],
  };
  private readonly inFlight: Record<Priority, number> = {
    interactive: 0,
    background: 0,
  };
  private backgroundStarts: number[] = [];
  private invalid: { at: number; status: number }[] = [];
  private readonly onPause: ((paused: Paused) => void) | undefined;
  private pausedUntil = 0;
  private timer: { at: number; handle: NodeJS.Timeout } | undefined;

  constructor(options: {
    clock: Clock;
    log: Log;
    onPause?: (paused: Paused) => void;
  }) {
    this.clock = options.clock;
    this.log = options.log;
    this.onPause = options.onPause;
  }

  run<T>(priority: Priority, call: () => Promise<T>): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    this.waiting[priority].push({
      settle: async () => {
        try {
          resolve(await call());
        } catch (error) {
          this.observe(priority, error);
          reject(error);
        }
      },
      reject,
    });
    this.pump();
    return promise;
  }

  pausedUntilAt(): Date | null {
    return this.pausedUntil > this.clock.now().getTime()
      ? new Date(this.pausedUntil)
      : null;
  }

  invalidResponse(status = 0): void {
    this.countInvalid(this.now(), status);
    this.pump();
  }

  private now(): number {
    return this.clock.now().getTime();
  }

  private pump(): void {
    const now = this.now();
    this.refuseLongBackgroundWaits(now);
    while (
      this.inFlight.interactive + this.inFlight.background <
      LIMITS.inFlight
    ) {
      const interactive = this.waiting.interactive.shift();
      if (interactive !== undefined) {
        void this.execute("interactive", interactive);
        continue;
      }
      if (this.waiting.background.length === 0) return;
      if (this.inFlight.background >= LIMITS.backgroundInFlight) return;
      const wait = this.backgroundWait(now);
      if (wait > 0) {
        this.wakeAt(now + wait);
        return;
      }
      const background = this.waiting.background.shift();
      if (background === undefined) return;
      this.backgroundStarts = [...this.backgroundStarts, now].slice(
        -LIMITS.backgroundStartsPerSecond,
      );
      void this.execute("background", background);
    }
  }

  private backgroundWait(now: number): number {
    const window = this.backgroundStarts;
    const oldest = window[window.length - LIMITS.backgroundStartsPerSecond];
    const paced = oldest === undefined ? 0 : oldest + 1_000 - now;
    return Math.max(0, paced, this.pausedUntil - now);
  }

  private refuseLongBackgroundWaits(now: number): void {
    const retryAfterMs = this.pausedUntil - now;
    if (retryAfterMs <= LIMITS.longestWaitMs) return;
    const refused = this.waiting.background;
    this.waiting.background = [];
    for (const entry of refused) {
      entry.reject(
        new DiscordError(
          "rate_limited",
          "Background Discord calls are paused",
          { retryAfterMs },
        ),
      );
    }
  }

  private wakeAt(at: number): void {
    if (this.timer !== undefined && this.timer.at <= at) return;
    if (this.timer !== undefined) clearTimeout(this.timer.handle);
    const handle = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, at - this.now());
    handle.unref();
    this.timer = { at, handle };
  }

  private async execute(priority: Priority, entry: Entry): Promise<void> {
    this.inFlight[priority] += 1;
    try {
      await entry.settle();
    } finally {
      this.inFlight[priority] -= 1;
      this.pump();
    }
  }

  private observe(priority: Priority, error: unknown): void {
    if (priority !== "background") return;
    if (!(error instanceof DiscordError) || error.kind !== "rate_limited")
      return;
    this.pause(this.now() + (error.retryAfterMs ?? 0));
  }

  private countInvalid(now: number, status: number): void {
    const since = now - LIMITS.invalidWindowMs;
    this.invalid = [
      ...this.invalid.filter((seen) => seen.at > since),
      { at: now, status },
    ];
    if (this.invalid.length <= LIMITS.invalidResponses) return;
    const counted = this.invalid;
    this.invalid = [];
    this.pause(now + LIMITS.invalidPauseMs);
    this.log.error(
      { pauseMs: LIMITS.invalidPauseMs },
      `More than ${LIMITS.invalidResponses} Discord responses with status 401, 403 or 429 in a minute; background calls are paused`,
    );
    this.onPause?.({
      until: new Date(this.pausedUntil),
      refused: counted.length,
      commonest: commonest(counted.map((seen) => seen.status)),
    });
  }

  private pause(until: number): void {
    this.pausedUntil = Math.max(this.pausedUntil, until);
  }
}

export function queuedDiscord(
  inner: Discord,
  queue: OutboundQueue,
  priority: Priority = "interactive",
): Discord {
  const at = <T>(call: () => Promise<T>) => queue.run(priority, call);
  const interactive = <T>(call: () => Promise<T>) =>
    queue.run("interactive", call);
  return {
    getMember: async (userId) =>
      (await inner.getMember(userId)) ?? at(() => inner.fetchMember(userId)),
    fetchMember: (userId) => at(() => inner.fetchMember(userId)),
    listMembers: () => inner.listMembers(),
    listRoles: () => inner.listRoles(),
    listEmojis: () => at(() => inner.listEmojis()),
    channelAccess: (channelId) => inner.channelAccess(channelId),
    listVoiceChannels: () => inner.listVoiceChannels(),
    gatewayReady: () => inner.gatewayReady(),
    voiceMembers: (channelId) => inner.voiceMembers(channelId),
    voiceChannelOf: (userId) => inner.voiceChannelOf(userId),
    addRole: (userId, roleId, reason) =>
      at(() => inner.addRole(userId, roleId, reason)),
    removeRole: (userId, roleId, reason) =>
      at(() => inner.removeRole(userId, roleId, reason)),
    setNickname: (userId, nickname, reason) =>
      at(() => inner.setNickname(userId, nickname, reason)),
    renameChannel: (channelId, name, reason) =>
      at(() => inner.renameChannel(channelId, name, reason)),
    createThread: (channelId, thread) =>
      at(() => inner.createThread(channelId, thread)),
    findThread: (channelId, name) =>
      at(() => inner.findThread(channelId, name)),
    listThreads: (channelId, name) =>
      at(() => inner.listThreads(channelId, name)),
    threadExists: (threadId) => at(() => inner.threadExists(threadId)),
    archiveThread: (threadId) => at(() => inner.archiveThread(threadId)),
    findMessage: (channelId, footer) =>
      at(() => inner.findMessage(channelId, footer)),
    findOwnMessage: (channelId, search) =>
      at(() => inner.findOwnMessage(channelId, search)),
    sendMessage: (channelId, message, options) =>
      at(() => inner.sendMessage(channelId, message, options)),
    editMessage: (channelId, messageId, message) =>
      at(() => inner.editMessage(channelId, messageId, message)),
    sendDm: (userId, message, options) =>
      at(() => inner.sendDm(userId, message, options)),
    editReply: (token, message) =>
      interactive(() => inner.editReply(token, message)),
    followUp: (token, message, options) =>
      interactive(() => inner.followUp(token, message, options)),
    editFollowUp: (token, messageId, message) =>
      interactive(() => inner.editFollowUp(token, messageId, message)),
    as: (next) => queuedDiscord(inner, queue, next),
  };
}
