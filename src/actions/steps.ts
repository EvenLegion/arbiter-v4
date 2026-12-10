import { z } from "zod";
import type { App } from "../app.ts";
import type { Db } from "../db/client.ts";
import type { Discord, Priority } from "../discord/port.ts";
import { discordReason } from "../discord/replies.ts";
import { causeOf, recordCause, type Cause } from "./outcome.ts";
import { clip } from "../discord/message-parts.ts";
import {
  classify,
  errorText,
  RATE_LIMITED_FOR_MS,
  type Classified,
} from "./errors.ts";
import {
  Cancelled,
  isInterrupt,
  LeaseLost,
  StepFailed,
  Stopping,
} from "./interrupts.ts";
import { itemSummary, type Progress } from "./item-summary.ts";
import { createForEachItem, type ForEachItem } from "./for-each-item.ts";
import { saveSteps, type ActionRow, type Tx } from "./store.ts";

const seq = z.number().int().optional();
const remedy = z.string().optional().catch(undefined);

const optional = z.literal(true).optional().catch(undefined);

const stepRecord = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    label: z.string(),
    result: z.unknown().optional(),
    items: itemSummary.optional(),
    remedy,
    seq,
  }),
  z.object({
    status: z.literal("started"),
    label: z.string(),
    optional,
    remedy,
    seq,
  }),
  z.object({
    status: z.literal("failed"),
    label: z.string(),
    reason: z.string(),
    kind: z.string().optional(),
    items: itemSummary.optional(),
    remedy,
    seq,
  }),
  z.object({
    status: z.literal("unknown"),
    label: z.string(),
    effect: z.enum(["commit", "retry"]).optional(),
    optional,
    bug: z.string().optional().catch(undefined),
    remedy,
    seq,
  }),
]);

const stepsSchema = z.record(z.string(), stepRecord);

export type StepRecord = z.infer<typeof stepRecord>;

export type Steps = Record<string, StepRecord>;

export const ordered = (steps: Steps): Steps =>
  Object.fromEntries(
    Object.entries(steps)
      .map((entry, index) => ({ entry, at: entry[1].seq ?? index }))
      .toSorted((a, b) => a.at - b.at)
      .map(({ entry }) => entry),
  );

export const numbered = (steps: Steps): Steps =>
  Object.fromEntries(
    Object.entries(steps).map(([name, record], index) => [
      name,
      { ...record, seq: index },
    ]),
  );

export const stepsReadable = (value: unknown): boolean =>
  stepsSchema.safeParse(value).success;

export const readSteps = (value: unknown): Steps =>
  ordered(stepsSchema.safeParse(value).data ?? {});

export interface CommitOptions {
  readonly label?: string;
}

export interface StepOptions extends CommitOptions {
  readonly mode?: "retry" | "once";
  readonly required?: boolean;
  readonly remedy?: string;
}

type Result<S extends z.ZodType> = { readonly result: S };

type Once = { readonly required?: true };

type Optional = { readonly required: false };

const SKIPPED_ON_LAST_ATTEMPT: readonly Classified["kind"][] = [
  "transient",
  "bug",
];

const BUG_TEXT_LIMIT = 200;

const firstLine = (text: string) => text.split(/\r\n|\r|\n/)[0] ?? "";

type Write<T> = (tx: Tx) => Promise<T>;

export interface Commit {
  (name: string, write: Write<unknown>, options?: CommitOptions): Promise<void>;
  <S extends z.ZodType>(
    name: string,
    write: Write<z.input<S>>,
    options: CommitOptions & Result<S>,
  ): Promise<z.output<S>>;
}

export interface Step {
  (
    name: string,
    run: () => Promise<unknown>,
    options?: StepOptions,
  ): Promise<void>;
  <S extends z.ZodType>(
    name: string,
    run: () => Promise<z.input<S>>,
    options: StepOptions & Result<S> & Once,
  ): Promise<z.output<S>>;
  <S extends z.ZodType>(
    name: string,
    run: () => Promise<z.input<S>>,
    options: StepOptions & Result<S> & Optional,
  ): Promise<z.output<S> | undefined>;
}

export type Services = Omit<App, "actions" | "status">;

export interface ActionContext extends Services {
  readonly action: {
    readonly id: number;
    readonly ref: string;
    readonly kind: string;
    readonly actorDiscordUserId: string | null;
    readonly replyToken: string | null;
  };
  readonly commit: Commit;
  readonly step: Step;
  readonly forEachItem: ForEachItem;
  readonly knows: (kind: string) => boolean;
}

export interface ActionDefinition {
  readonly kind: string;
  readonly bulk: boolean;
  readonly priority: Priority;
  readonly reportsSuccess: boolean;
  readonly interruptedNote?: string;
  validate(input: unknown): void;
  singletonKey(input: unknown): string | null;
  describe(input: unknown): string | undefined;
  run(ctx: ActionContext, payload: unknown): Promise<string | void>;
}

export function defineAction<Schema extends z.ZodType>(definition: {
  readonly kind: string;
  readonly input: Schema;
  readonly priority?: Priority;
  readonly bulk?: boolean;
  singletonKey?(input: z.output<Schema>): string;
  describe?(input: z.output<Schema>): string;
  readonly reportsSuccess?: boolean;
  readonly interruptedNote?: string;
  run(ctx: ActionContext, input: z.output<Schema>): Promise<string | void>;
}): ActionDefinition {
  const { kind, input } = definition;
  const bulk = definition.bulk ?? false;
  return {
    kind,
    bulk,
    priority: definition.priority ?? (bulk ? "background" : "interactive"),
    reportsSuccess: definition.reportsSuccess ?? false,
    ...(definition.interruptedNote === undefined
      ? {}
      : { interruptedNote: definition.interruptedNote }),
    validate: (value) => {
      input.parse(value);
    },
    singletonKey: (value) =>
      definition.singletonKey?.(input.parse(value)) ?? null,
    describe: (value) => {
      const parsed = input.safeParse(value);
      return parsed.success ? definition.describe?.(parsed.data) : undefined;
    },
    run: (ctx, payload) => definition.run(ctx, input.parse(payload)),
  };
}

const done = (label: string, result: unknown): StepRecord =>
  result === undefined
    ? { status: "done", label }
    : { status: "done", label, result: JSON.parse(JSON.stringify(result)) };

const read = (schema: z.ZodType | undefined, record: StepRecord) =>
  schema === undefined || record.status !== "done"
    ? undefined
    : schema.parse(record.result);

export interface Run {
  readonly ctx: ActionContext;
  readonly steps: Steps;
  partial(): boolean;
  certain(): boolean;
  fannedOut(): boolean;
  interrupted():
    | {
        readonly name: string;
        readonly label: string;
        readonly remedy?: string;
      }
    | undefined;
}

export function startRun(options: {
  readonly services: Services;
  readonly discord: Discord;
  readonly row: ActionRow;
  readonly workerId: string;
  readonly stopping: () => boolean;
  readonly progress?: (progress: Progress) => Promise<void>;
  readonly committed?: () => void;
  readonly knows?: (kind: string) => boolean;
}): Run {
  const { services, row, workerId } = options;
  const { db, clock } = services;
  const ref = `A-${row.id}`;
  const owner = { id: row.id, workerId, attempts: row.attempts };
  const lastAttempt = row.attempts + 1 >= row.maxAttempts;
  const limitedTooLong = () =>
    clock.now().getTime() - (row.startedAt ?? row.createdAt).getTime() >
    RATE_LIMITED_FOR_MS;
  const steps: Steps = ordered(stepsSchema.parse(row.steps));
  let saved = JSON.stringify(steps);
  let cancelled = row.cancelRequestedAt !== null;
  let partial = false;
  let certain = true;
  let fannedOut = false;
  let interrupted: { name: string; label: string; remedy?: string } | undefined;

  const boundary = () => {
    if (options.stopping()) throw new Stopping(`${ref} stops for shutdown`);
    if (cancelled) throw new Cancelled(`${ref} was cancelled`);
  };

  const named = (name: string) => {
    if (/^\d+$/.test(name)) {
      throw new Error(`${ref}: step name ${name} may not be a number`);
    }
  };

  const lost = () => new LeaseLost(`${ref} is no longer leased to ${workerId}`);

  const fail = (required: boolean, label: string, cause: Cause): undefined => {
    if (required) throw new StepFailed(label, cause);
    partial = true;
    return undefined;
  };

  const persist = async (tx: Db | Tx = db, progress?: Progress) => {
    const json = JSON.stringify(steps);
    const result = await saveSteps(
      tx,
      owner,
      numbered(steps),
      clock.now(),
      progress,
    );
    if (result === undefined) throw lost();
    cancelled ||= result.cancelRequestedAt !== null;
    saved = json;
  };

  function step(
    name: string,
    run: () => Promise<unknown>,
    stepOptions?: StepOptions,
  ): Promise<void>;
  function step<S extends z.ZodType>(
    name: string,
    run: () => Promise<z.input<S>>,
    stepOptions: StepOptions & Result<S> & Once,
  ): Promise<z.output<S>>;
  function step<S extends z.ZodType>(
    name: string,
    run: () => Promise<z.input<S>>,
    stepOptions: StepOptions & Result<S> & Optional,
  ): Promise<z.output<S> | undefined>;
  async function step(
    name: string,
    run: () => Promise<unknown>,
    stepOptions: StepOptions & Partial<Result<z.ZodType>> = {},
  ): Promise<unknown> {
    const { label = name, mode = "retry", required = true } = stepOptions;
    const fix =
      stepOptions.remedy === undefined ? {} : { remedy: stepOptions.remedy };
    const once = required ? {} : ({ optional: true } as const);
    named(name);
    const prior = steps[name];
    if (prior?.status === "done") return read(stepOptions.result, prior);
    if (prior?.status === "started") {
      steps[name] = { status: "unknown", label, ...once, ...fix };
      return fail(required, label, "interrupted");
    }
    if (prior !== undefined) {
      if (prior.remedy === undefined && fix.remedy !== undefined) {
        steps[name] = { ...prior, ...fix };
      }
      return fail(required, label, recordCause(prior) ?? "discord");
    }
    boundary();
    if (mode === "once") {
      steps[name] = { status: "started", label, ...once, ...fix };
      await persist().catch((error: unknown) => {
        delete steps[name];
        throw error;
      });
      if (cancelled) {
        delete steps[name];
        await persist();
        throw new Cancelled(`${ref} was cancelled`);
      }
    }
    let value: unknown;
    try {
      value = await run();
    } catch (error) {
      const classified = classify(error);
      if (classified.kind === "permanent") {
        const reason = discordReason(classified.discord);
        const kind = classified.discord;
        steps[name] = { status: "failed", label, reason, kind, ...fix };
        return fail(required, label, causeOf(classified));
      }
      if (mode === "retry") {
        const skip =
          classified.kind === "rate_limited"
            ? limitedTooLong()
            : lastAttempt && SKIPPED_ON_LAST_ATTEMPT.includes(classified.kind);
        if (!required && skip && !isInterrupt(error)) {
          const bug =
            classified.kind === "bug"
              ? { bug: clip(firstLine(errorText(error)), BUG_TEXT_LIMIT) }
              : {};
          const fields = { err: error, ref, step: name };
          if (classified.kind === "bug") {
            services.log.error(fields, "Bug; optional step skipped");
          } else {
            services.log.warn(fields, "Step skipped");
          }
          steps[name] = {
            status: "unknown",
            label,
            effect: "retry",
            ...bug,
            ...fix,
          };
          return fail(required, label, causeOf(classified));
        }
        if (classified.kind !== "user") interrupted = { name, label, ...fix };
        throw error;
      }
      if (classified.kind === "rate_limited" || classified.kind === "user") {
        delete steps[name];
        throw error;
      }
      services.log.warn({ err: error, ref, step: name }, "Outcome unknown");
      steps[name] = { status: "unknown", label, ...once, ...fix };
      return fail(required, label, causeOf(classified));
    }
    const record = done(label, value);
    steps[name] = record;
    return read(stepOptions.result, record);
  }

  function commit(
    name: string,
    write: Write<unknown>,
    commitOptions?: CommitOptions,
  ): Promise<void>;
  function commit<S extends z.ZodType>(
    name: string,
    write: Write<z.input<S>>,
    commitOptions: CommitOptions & Result<S>,
  ): Promise<z.output<S>>;
  async function commit(
    name: string,
    write: (tx: Tx) => Promise<unknown>,
    commitOptions: CommitOptions & Partial<Result<z.ZodType>> = {},
  ): Promise<unknown> {
    const { label = name } = commitOptions;
    named(name);
    const prior = steps[name];
    if (prior?.status === "done") return read(commitOptions.result, prior);
    boundary();
    const now = clock.now();
    let committing = false;
    const record = await db
      .transaction(async (tx) => {
        const written = done(label, await write(tx));
        const next = { ...steps, [name]: written };
        const result = await saveSteps(tx, owner, numbered(next), now);
        if (result === undefined) throw lost();
        cancelled ||= result.cancelRequestedAt !== null;
        committing = true;
        return written;
      })
      .catch((error: unknown) => {
        if (committing) {
          certain = false;
          steps[name] = { status: "unknown", label, effect: "commit" };
        }
        throw error;
      });
    steps[name] = record;
    saved = JSON.stringify(steps);
    options.committed?.();
    return read(commitOptions.result, record);
  }

  const forEachItem = createForEachItem({
    db,
    clock,
    log: services.log,
    ref,
    owner,
    steps,
    dirty: () => JSON.stringify(steps) !== saved,
    persist,
    fail,
    partial: () => {
      partial = true;
    },
    began: () => {
      fannedOut = true;
    },
    stopping: options.stopping,
    cancelled: () => cancelled,
    lastChance: limitedTooLong,
    progress: options.progress ?? (() => Promise.resolve()),
    lost,
    uncertain: () => {
      certain = false;
    },
  });

  const ctx: ActionContext = {
    ...services,
    discord: options.discord,
    log: services.log.child({ ref }),
    action: {
      id: row.id,
      ref,
      kind: row.kind,
      actorDiscordUserId: row.actorDiscordUserId,
      replyToken:
        row.replyExpiresAt !== null && row.replyExpiresAt > clock.now()
          ? row.replyToken
          : null,
    },
    commit,
    step,
    forEachItem,
    knows: options.knows ?? (() => false),
  };
  return {
    ctx,
    steps,
    partial: () => partial,
    certain: () => certain,
    fannedOut: () => fannedOut,
    interrupted: () => interrupted,
  };
}

export async function enteredFirstTime(
  ctx: Pick<ActionContext, "commit">,
  name: string,
  label: string,
): Promise<boolean> {
  let first = false;
  await ctx.commit(
    name,
    () => {
      first = true;
      return Promise.resolve();
    },
    { label },
  );
  return first;
}
