import { randomUUID } from "node:crypto";
import type { RecordAction } from "../discord/router.ts";
import { mayHaveCommitted, UserError } from "./errors.ts";
import { execute } from "./execute.ts";
import type { ActionDefinition, Services } from "./steps.ts";
import {
  claimActions,
  findByDedupeKey,
  insertAction,
  LEASE_MS,
  type ActionRow,
  type NewAction,
} from "./store.ts";

export const SLOTS = 4;
export const BULK_SLOTS = 1;
export const FAST_POLL_MS = 5_000;
export const STARTUP_WINDOW_MS = 5 * 60_000;
export const FALLBACK_POLL_MS = 15 * 60_000;
export const REPLY_TTL_MS = 15 * 60_000;
export const MAYBE_RECORDED =
  "I could not confirm this was recorded. Check `/staff actions` before trying again.";

export interface Actions {
  readonly workerId: string;
  readonly record: RecordAction;
  submit(
    kind: string,
    input: unknown,
    options: Omit<NewAction, "kind" | "payload">,
  ): Promise<ActionRow | undefined>;
  start(): void;
  stop(): Promise<void>;
  drain(): Promise<void>;
}

const inputOf: (ix: Parameters<RecordAction>[0]) => unknown = (ix) => {
  if (ix.type === "command") return ix.options;
  if (ix.type === "button") return { args: ix.args, messageId: ix.messageId };
  return { args: ix.args, fields: ix.fields };
};

export function createActions(
  services: Services,
  definitions: readonly ActionDefinition[],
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

  const running = new Map<number, Promise<void>>();
  const busy = { all: 0, bulk: 0 };
  let started = false;
  let stopping = false;
  let maybeQueued = false;
  let claiming: Promise<void> | undefined;
  let again = false;
  const timers = new Set<NodeJS.Timeout>();
  let startedAt = clock.now().getTime();

  const now = () => clock.now();
  const hasSlot = (bulk: boolean) =>
    !stopping && busy.all < SLOTS && (!bulk || busy.bulk < BULK_SLOTS);
  const take = (bulk: boolean, sign: 1 | -1) => {
    busy.all += sign;
    if (bulk) busy.bulk += sign;
  };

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
      stopping: () => stopping,
    };
    const done = execute(execution, row)
      .then((runAt) => {
        if (runAt !== undefined) at(runAt.getTime());
      })
      .catch((error: unknown) => {
        log.error(
          { err: error, ref: `A-${row.id}` },
          "Could not record the action's outcome; it resumes when its lease expires",
        );
        at(now().getTime() + LEASE_MS + 1_000);
      })
      .finally(() => {
        if (running.get(row.id) === done) running.delete(row.id);
        take(definition.bulk, -1);
        if (maybeQueued || definition.bulk) wake();
      });
    running.set(row.id, done);
  }

  async function claimOnce(): Promise<number> {
    const free = stopping ? 0 : SLOTS - busy.all;
    if (free <= 0) return 0;
    const bulkFree = BULK_SLOTS - busy.bulk;
    busy.all += free;
    busy.bulk += bulkFree;
    let rows: ActionRow[] = [];
    try {
      rows = await claimActions(db, {
        workerId,
        now: now(),
        kinds,
        bulkKinds,
        free,
        bulkFree,
      });
    } finally {
      const bulk = rows.filter((row) => definitionOf(row.kind).bulk).length;
      busy.all -= free - rows.length;
      busy.bulk -= bulkFree - bulk;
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
        log.error(
          { err: error },
          "Claiming actions failed; the next poll retries",
        );
      })
      .finally(() => {
        claiming = undefined;
      });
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

  function at(time: number): void {
    later(time - now().getTime(), () => {
      if (now().getTime() < time) at(time);
      else wake();
    });
  }

  function poll(): void {
    const age = now().getTime() - startedAt;
    later(age < STARTUP_WINDOW_MS ? FAST_POLL_MS : FALLBACK_POLL_MS, () => {
      wake();
      poll();
    });
  }

  async function submit(
    kind: string,
    input: unknown,
    options: Omit<NewAction, "kind" | "payload">,
  ): Promise<ActionRow | undefined> {
    const definition = definitionOf(kind);
    definition.validate(input);
    const { bulk } = definition;
    const reserved = hasSlot(bulk);
    if (reserved) take(bulk, 1);
    let row: ActionRow | undefined;
    let inserted = false;
    try {
      row = await insertAction(
        db,
        { ...options, kind, payload: input },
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
    if (inserted && row?.status === "RUNNING") launch(row);
    if (row?.status === "QUEUED") {
      maybeQueued = true;
      wake();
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
        throw new UserError(MAYBE_RECORDED);
      },
    );
    if (found === undefined) throw error;
    log.warn(
      { err: error, ref: `A-${found.id}` },
      "Insert confirmed by lookup",
    );
    return found;
  }

  return {
    workerId,
    submit,
    async record(ix, ref) {
      await submit(ref.kind, inputOf(ix), {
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
      await claiming;
      await Promise.all(running.values());
    },
    async drain() {
      for (;;) {
        await Promise.all(running.values());
        if ((await claimOnce()) === 0 && running.size === 0) return;
      }
    },
  };
}
