import { randomUUID } from "node:crypto";
import { z } from "zod";
import { STALE_CONTROL } from "../discord/replies.ts";
import type { RecordAction } from "../discord/router.ts";
import {
  invalidInput,
  MaybeRecorded,
  mayHaveCommitted,
  UserError,
  type Refusal,
} from "./errors.ts";
import {
  EXPIRY_NOTICE_MS,
  expiryText,
  QUEUED_NOTICE_MS,
  queuedText,
} from "./delivery.ts";
import { streak } from "../incidents/watch.ts";
import { execute } from "./execute.ts";
import { Slots } from "./slots.ts";
import type { ActionDefinition, Services } from "./steps.ts";
import {
  claimActions,
  findByDedupeKey,
  findConflicting,
  insertAction,
  LEASE_MS,
  nextRunAt,
  queuedState,
  renewLeases,
  type ActionRow,
  type NewAction,
} from "./store.ts";

export const FAST_POLL_MS = 5_000;
export const STARTUP_WINDOW_MS = 5 * 60_000;
export const FALLBACK_POLL_MS = 15 * 60_000;
export const REPLY_TTL_MS = 15 * 60_000;
export const RENEW_MS = 20_000;
const NOT_CONFIRMED: Refusal = [
  "I could not confirm this was recorded.",
  "Check `/staff actions` before trying again.",
];

export const MAYBE_RECORDED = NOT_CONFIRMED.join(" ");

const startedBy = (row: ActionRow) =>
  row.actorDiscordUserId === null ? "the bot" : `<@${row.actorDiscordUserId}>`;

export const alreadyRunning = (row: ActionRow): Refusal => [
  `Already running as A-${row.id}, started by ${startedBy(row)} <t:${Math.floor(row.createdAt.getTime() / 1000)}:R>.`,
  "Wait for it to finish, or stop it with `/staff actions cancel`.",
];

export const JUST_ENDED: Refusal = [
  "The run that was in the way has just ended.",
  "Try again.",
];

export interface Actions {
  readonly workerId: string;
  readonly bulkKinds: readonly string[];
  readonly record: RecordAction;
  submit(
    kind: string,
    input: unknown,
    options: Omit<NewAction, "kind" | "payload">,
  ): Promise<ActionRow | undefined>;
  start(): void;
  stop(): Promise<number>;
  drain(): Promise<void>;
}

const inputOf: (ix: Parameters<RecordAction>[0]) => unknown = (ix) => {
  if (ix.type === "command") return ix.options;
  if (ix.type === "button") return { args: ix.args, messageId: ix.messageId };
  return { args: ix.args, fields: ix.fields };
};

const NEXT_LOOKUP_RETRY_MS = 30_000;

const NOTICED: ReadonlySet<ActionRow["source"]> = new Set([
  "command",
  "modal",
  "button",
]);

export const CLAIM_RETRY_MS = [5_000, 30_000, 120_000] as const;

export const claimRetryDelay = (failures: number): number =>
  CLAIM_RETRY_MS[Math.min(failures, CLAIM_RETRY_MS.length) - 1] ??
  CLAIM_RETRY_MS[0];

export function createActions(
  services: Services,
  definitions: readonly ActionDefinition[],
  hooks: {
    readonly settled?: (kind: string) => void;
    readonly committed?: (kind: string) => void;
  } = {},
): Actions {
  const { db, clock, log } = services;
  const workerId = `worker-${randomUUID().slice(0, 8)}`;
  const byKind = new Map<string, ActionDefinition>();
  for (const definition of definitions) {
    if (byKind.has(definition.kind)) {
      throw new Error(`Two actions are defined for ${definition.kind}`);
    }
    byKind.set(definition.kind, definition);
  }
  const kinds = definitions.filter((d) => !d.bulk).map((d) => d.kind);
  const bulkKinds = definitions.filter((d) => d.bulk).map((d) => d.kind);
  const interactiveKinds = definitions
    .filter((d) => d.priority === "interactive")
    .map((d) => d.kind);

  const running = new Map<number, Promise<void>>();
  const attemptsOf = new Map<number, number>();
  const leaseEnds = new Map<number, number>();
  const expiring = new Set<number>();
  let lookupRetry = false;
  let handedBack = 0;
  const submissions = new Set<Promise<unknown>>();
  let claimFailures = 0;
  const claims = streak((incident) => services.incidents.report(incident), {
    key: "claim",
    down: {
      severity: "error",
      title: "I cannot read my action queue",
      body: "Claiming queued actions failed 3 times in a row. Queued work is waiting; I keep trying.",
    },
    back: {
      severity: "info",
      title: "I can read my action queue again",
      body: "Queued work is running again.",
    },
  });
  let retryHandle: NodeJS.Timeout | undefined;
  const slots = new Slots();
  let started = false;
  let stopping = false;
  let maybeQueued = false;
  let claiming: Promise<void> | undefined;
  let again = false;
  let renewing = false;
  let armedFor: number | undefined;
  const timers = new Set<NodeJS.Timeout>();
  const notes = new Map<number, string>();
  const waiting = new Set<number>();
  let startedAt = clock.now().getTime();

  const now = () => clock.now();
  const hasSlot = (bulk: boolean) => !stopping && slots.has(bulk);
  const take = (bulk: boolean, sign: 1 | -1) => slots.take(bulk, sign);

  function definitionOf(kind: string): ActionDefinition {
    const definition = byKind.get(kind);
    if (definition === undefined) throw new Error(`No action ${kind}`);
    return definition;
  }

  function launch(row: ActionRow): void {
    const definition = definitionOf(row.kind);
    const execution = {
      services,
      definition,
      workerId,
      stopping: () => stopping || expiring.has(row.id),
      notes,
      queuedAgain: () => {
        if (stopping) handedBack += 1;
      },
      committed: () => hooks.committed?.(row.kind),
      knows: (kind: string) => byKind.has(kind),
    };
    waiting.delete(row.id);
    const done = execute(execution, row)
      .then((runAt) => {
        if (runAt === undefined) notes.delete(row.id);
        else at(runAt.getTime());
      })
      .catch((error: unknown) => {
        log.error(
          { err: error, ref: `A-${row.id}` },
          "Could not record the action's outcome; it resumes when its lease expires",
        );
        services.incidents.report({
          key: "outcome",
          severity: "error",
          title: "Could not confirm an action's outcome was saved",
          ref: `A-${row.id}`,
          body: "Saving its outcome or how its report was delivered failed. If it had not ended, it resumes when its lease expires.",
          todo: "Check it with the command in the Reference field. If this repeats, others may be affected: `/staff actions list status:RUNNING` shows them.",
        });
        at(now().getTime() + LEASE_MS + 1_000);
      })
      .finally(() => {
        if (running.get(row.id) === done) {
          running.delete(row.id);
          attemptsOf.delete(row.id);
          leaseEnds.delete(row.id);
          expiring.delete(row.id);
        }
        take(definition.bulk, -1);
        wake();
        hooks.settled?.(row.kind);
      });
    running.set(row.id, done);
    attemptsOf.set(row.id, row.attempts);
    leaseEnds.set(
      row.id,
      row.leaseUntil?.getTime() ?? now().getTime() + LEASE_MS,
    );
    if (!renewing) renew();
  }

  function renew(): void {
    renewing = true;
    const handle = setTimeout(() => {
      if (attemptsOf.size === 0) {
        renewing = false;
        return;
      }
      const held = [...attemptsOf].map(([id, attempts]) => ({ id, attempts }));
      const renewedAt = now();
      renewLeases(db, workerId, held, renewedAt)
        .then(() => {
          for (const { id } of held) {
            if (leaseEnds.has(id))
              leaseEnds.set(id, renewedAt.getTime() + LEASE_MS);
          }
        })
        .catch((error: unknown) => {
          const lapsing = held.filter(({ id }) => {
            const end = leaseEnds.get(id);
            return end !== undefined && end - now().getTime() < 2 * RENEW_MS;
          });
          for (const { id } of lapsing) expiring.add(id);
          log.error(
            { err: error, stopping: lapsing.map(({ id }) => `A-${id}`) },
            "Could not renew the leases of running actions; those whose lease ends before the next renewal stop at their next checkpoint",
          );
        })
        .finally(renew);
    }, RENEW_MS);
    handle.unref();
  }

  async function claimOnce(): Promise<number> {
    if (stopping || !slots.has(false)) return 0;
    const reserved = slots.reserveFree();
    const { free } = reserved;
    let rows: ActionRow[] = [];
    try {
      rows = await claimActions(db, {
        workerId,
        now: now(),
        kinds,
        bulkKinds,
        interactiveKinds,
        running: [...running.keys()],
        ...reserved,
      });
      claimFailures = 0;
      claims.succeeded();
      clearRetry();
    } finally {
      const bulk = rows.filter((row) => definitionOf(row.kind).bulk).length;
      slots.releaseUnclaimed(reserved, { all: rows.length, bulk });
    }
    maybeQueued = rows.length === free;
    for (const row of rows) launch(row);
    return rows.length;
  }

  function wake(): void {
    if (!started || stopping) return;
    if (claiming !== undefined) {
      again = true;
      return;
    }
    claiming = (async () => {
      do {
        again = false;
        await claimOnce();
      } while (again);
    })()
      .catch((error: unknown) => {
        claimFailures += 1;
        claims.failed();
        const retryInMs = claimRetryDelay(claimFailures);
        log.error(
          { err: error, failures: claimFailures, retryInMs },
          "Claiming actions failed; trying again",
        );
        retryClaim(retryInMs);
      })
      .finally(() => {
        claiming = undefined;
      });
  }

  function clearRetry(): void {
    if (retryHandle !== undefined) {
      clearTimeout(retryHandle);
      timers.delete(retryHandle);
    }
    retryHandle = undefined;
  }

  function retryClaim(delayMs: number): void {
    if (!started || stopping) return;
    if (retryHandle !== undefined) return;
    const handle = setTimeout(() => {
      timers.delete(handle);
      retryHandle = undefined;
      wake();
    }, delayMs);
    handle.unref();
    timers.add(handle);
    retryHandle = handle;
  }

  function scheduledWake(): void {
    if (retryHandle === undefined) wake();
  }

  function later(delayMs: number, fire: () => void): void {
    if (!started || stopping) return;
    const handle = setTimeout(
      () => {
        timers.delete(handle);
        fire();
      },
      Math.max(0, delayMs),
    );
    handle.unref();
    timers.add(handle);
  }

  function watchQueued(row: ActionRow): void {
    const expiresAt = row.replyExpiresAt?.getTime();
    if (row.replyToken === null || expiresAt === undefined) return;
    if (!NOTICED.has(row.source)) return;
    waiting.add(row.id);
    const bulk = definitionOf(row.kind).bulk;
    const tell = (content: (holder: number | null) => string) => () =>
      waiting.has(row.id)
        ? noticeQueued(row, bulk, content).catch((error: unknown) => {
            log.warn(
              { err: error, ref: `A-${row.id}` },
              "Queued notice not shown",
            );
          })
        : Promise.resolve();
    later(
      QUEUED_NOTICE_MS,
      () => void tell((holder) => queuedText(`A-${row.id}`, holder))(),
    );
    later(expiresAt - EXPIRY_NOTICE_MS - now().getTime(), () => {
      void tell(() => expiryText(`A-${row.id}`, "Still queued."))().finally(
        () => {
          waiting.delete(row.id);
        },
      );
    });
  }

  async function noticeQueued(
    row: ActionRow,
    bulk: boolean,
    content: (holder: number | null) => string,
  ): Promise<void> {
    const state = await queuedState(db, row.id, bulk ? bulkKinds : []);
    if (state?.status !== "QUEUED" || !waiting.has(row.id)) return;
    const message = { content: content(state.holder) };
    const token = row.replyToken ?? "";
    if (row.source !== "button") {
      await services.discord.editReply(token, message);
      return;
    }
    const noted = notes.get(row.id);
    if (noted !== undefined) {
      await services.discord.editFollowUp(token, noted, message);
      return;
    }
    const sent = await services.discord.followUp(token, message, {
      ephemeral: true,
    });
    notes.set(row.id, sent.messageId);
  }

  function at(time: number): void {
    later(time - now().getTime(), () => {
      if (now().getTime() < time) at(time);
      else scheduledWake();
    });
  }

  function poll(): void {
    const age = now().getTime() - startedAt;
    later(age < STARTUP_WINDOW_MS ? FAST_POLL_MS : FALLBACK_POLL_MS, () => {
      scheduledWake();
      if (now().getTime() - startedAt >= STARTUP_WINDOW_MS) armNext();
      poll();
    });
  }

  function armNext(): void {
    nextRunAt(db, [...kinds, ...bulkKinds], now())
      .then((next) => {
        if (next === undefined) return;
        if (next <= now()) {
          scheduledWake();
          armNext();
          return;
        }
        const time = next.getTime();
        if (armedFor !== undefined && armedFor <= time) return;
        armedFor = time;
        later(time - now().getTime(), () => {
          if (armedFor === time) armedFor = undefined;
          scheduledWake();
          armNext();
        });
      })
      .catch((error: unknown) => {
        log.warn(
          { err: error },
          "Could not read when the next action is due; trying again in 30 s",
        );
        if (lookupRetry) return;
        lookupRetry = true;
        later(NEXT_LOOKUP_RETRY_MS, () => {
          lookupRetry = false;
          scheduledWake();
          armNext();
        });
      });
  }

  function submit(
    kind: string,
    input: unknown,
    options: Omit<NewAction, "kind" | "payload">,
  ): Promise<ActionRow | undefined> {
    const submission = submitNow(kind, input, options);
    submissions.add(submission);
    return submission.finally(() => {
      submissions.delete(submission);
    });
  }

  async function submitNow(
    kind: string,
    input: unknown,
    options: Omit<NewAction, "kind" | "payload">,
  ): Promise<ActionRow | undefined> {
    const definition = definitionOf(kind);
    definition.validate(input);
    const { bulk } = definition;
    const singletonKey = definition.singletonKey(input);
    const reserved = hasSlot(bulk);
    if (reserved) take(bulk, 1);
    let row: ActionRow | undefined;
    let inserted = false;
    try {
      row = await insertAction(
        db,
        { ...options, kind, payload: input, singletonKey },
        { now: now(), runningOn: reserved ? workerId : null },
      );
      inserted = true;
    } catch (error) {
      const { dedupeKey } = options;
      if (!dedupeKey || !mayHaveCommitted(error)) throw error;
      row = await reconcile(dedupeKey, error);
    } finally {
      if (reserved && (!inserted || row === undefined)) {
        take(bulk, -1);
        if (maybeQueued) wake();
      }
    }
    if (inserted && row === undefined && singletonKey !== null) {
      const dedupeKey = options.dedupeKey ?? null;
      const found = await findConflicting(db, { dedupeKey, singletonKey });
      const duplicate = found.some((other) => other.dedupeKey === dedupeKey);
      if (dedupeKey !== null && duplicate) return undefined;
      const holder = found.find((other) => other.singletonKey === singletonKey);
      throw new UserError(...(holder ? alreadyRunning(holder) : JUST_ENDED));
    }
    if (inserted && row?.status === "RUNNING") launch(row);
    if (row?.status === "QUEUED") {
      maybeQueued = true;
      wake();
      if (inserted) watchQueued(row);
    }
    if (!inserted && row?.status === "RUNNING") {
      at((row.leaseUntil ?? now()).getTime() + 1_000);
    }
    return row;
  }

  async function reconcile(dedupeKey: string, error: unknown) {
    const found = await findByDedupeKey(db, dedupeKey).catch(
      (lookup: unknown) => {
        log.error({ err: [error, lookup], dedupeKey }, MAYBE_RECORDED);
        throw new MaybeRecorded(...NOT_CONFIRMED);
      },
    );
    if (found === undefined) {
      log.error({ err: error, dedupeKey }, MAYBE_RECORDED);
      throw new MaybeRecorded(...NOT_CONFIRMED);
    }
    log.warn(
      { err: error, ref: `A-${found.id}` },
      "Insert confirmed by lookup",
    );
    return found;
  }

  return {
    workerId,
    bulkKinds,
    submit,
    async record(ix, ref) {
      const input = inputOf(ix);
      try {
        definitionOf(ref.kind).validate(input);
      } catch (error) {
        if (!(error instanceof z.ZodError)) throw error;
        const typed = error.issues[0]?.path[0] === "fields";
        if (ix.type === "command" || typed) throw invalidInput(error);
        log.warn({ err: error, kind: ref.kind }, "Control input refused");
        throw new UserError(...STALE_CONTROL);
      }
      await submit(ref.kind, input, {
        source: ix.type,
        actorDiscordUserId: ix.actor.userId,
        dedupeKey: ix.id,
        replyToken: ix.token,
        replyExpiresAt: new Date(now().getTime() + REPLY_TTL_MS),
      });
    },
    start() {
      started = true;
      startedAt = now().getTime();
      wake();
      poll();
    },
    async stop() {
      stopping = true;
      for (const handle of timers) clearTimeout(handle);
      await Promise.allSettled(submissions);
      await claiming;
      await Promise.all(running.values());
      return handedBack;
    },
    async drain() {
      for (;;) {
        await Promise.all(running.values());
        if ((await claimOnce()) === 0 && running.size === 0) return;
      }
    },
  };
}
