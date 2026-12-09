import { DrizzleQueryError } from "drizzle-orm/errors";
import type { z } from "zod";
import { DiscordError, type DiscordErrorKind } from "../discord/port.ts";

export const NOTHING_MORE = "Nothing more to do.";

export type Refusal = readonly [reason: string, next: string];

export class UserError extends Error {
  override readonly name = "UserError";
  readonly reason: string;
  readonly next: string;

  constructor(reason: string, next: string) {
    super(`${reason} ${next}`);
    this.reason = reason;
    this.next = next;
  }
}

export class GaveUp extends UserError {}

export class SetupError extends UserError {}

export class MaybeRecorded extends UserError {}

export class RetryLater extends Error {
  override readonly name = "RetryLater";
}

export class ItemWarning extends Error {
  override readonly name = "ItemWarning";
}

function problem(issue: z.core.$ZodIssue | undefined): string {
  if (issue?.code === "too_small" && issue.origin === "string") {
    return Number(issue.minimum) <= 1
      ? "must not be empty"
      : `must be at least ${issue.minimum} characters`;
  }
  if (issue?.code === "too_big" && issue.origin === "string") {
    return `must be at most ${issue.maximum} characters`;
  }
  return "is not valid";
}

export function invalidInput(error: z.ZodError): UserError {
  const issue = error.issues[0];
  const field = issue?.path.join(".") || "input";
  return new UserError(
    `\`${field}\` ${problem(issue)}. Nothing was changed.`,
    "Try again with a valid value.",
  );
}

export function errorText(error: unknown): string {
  if (error instanceof DrizzleQueryError) {
    const cause = error.cause instanceof Error ? errorText(error.cause) : "";
    return cause === "" ? "Database error" : `Database error: ${cause}`;
  }
  if (!(error instanceof Error)) return String(error);
  const code: unknown = Reflect.get(error, "code");
  return error.message || (typeof code === "string" ? code : error.name);
}

export type Classified =
  | {
      readonly kind: "user";
      readonly message: string;
      readonly gaveUp?: true;
      readonly setup?: true;
    }
  | { readonly kind: "permanent"; readonly discord: DiscordErrorKind }
  | { readonly kind: "rate_limited"; readonly retryAfterMs: number }
  | { readonly kind: "transient" }
  | { readonly kind: "bug" };

export const MAX_ATTEMPTS = 5;

export const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000] as const;

const TRANSIENT_DISCORD: readonly DiscordErrorKind[] = ["unavailable"];

const TRANSIENT_CODES = new Set(
  "40001 40P01 53300 57P01 57P02 57P03 ECONNREFUSED ECONNRESET EPIPE ETIMEDOUT EAI_AGAIN".split(
    " ",
  ),
);

const TRANSIENT_MESSAGE =
  /Connection terminated|timeout exceeded when trying to connect/;

function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let current = error;
  while (current !== undefined && chain.length < 5) {
    chain.push(current);
    current = current instanceof Error ? current.cause : undefined;
  }
  return chain;
}

function transientDatabase(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code: unknown = Reflect.get(error, "code");
  if (typeof code === "string") {
    if (code.startsWith("08") || TRANSIENT_CODES.has(code)) return true;
  }
  return TRANSIENT_MESSAGE.test(error.message);
}

const UNCONFIRMED_CODES = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT"]);

function unconfirmed(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code: unknown = Reflect.get(error, "code");
  if (typeof code === "string") {
    if (code.startsWith("08") || code.startsWith("57P")) return true;
    if (UNCONFIRMED_CODES.has(code)) return true;
  }
  return /Connection terminated/.test(error.message);
}

export function mayHaveCommitted(error: unknown): boolean {
  return causes(error).some(unconfirmed);
}

export function classify(error: unknown): Classified {
  if (error instanceof GaveUp) {
    return { kind: "user", message: error.message, gaveUp: true };
  }
  if (error instanceof SetupError) {
    return { kind: "user", message: error.message, setup: true };
  }
  if (error instanceof UserError) {
    return { kind: "user", message: error.message };
  }
  if (error instanceof DiscordError) {
    if (error.kind === "rate_limited") {
      return {
        kind: "rate_limited",
        retryAfterMs: error.retryAfterMs ?? BACKOFF_MS[0],
      };
    }
    if (TRANSIENT_DISCORD.includes(error.kind)) return { kind: "transient" };
    return { kind: "permanent", discord: error.kind };
  }
  if (error instanceof RetryLater) return { kind: "transient" };
  if (causes(error).some(transientDatabase)) return { kind: "transient" };
  return { kind: "bug" };
}

export type Retry =
  | { readonly status: "QUEUED"; readonly attempts: number; delayMs: number }
  | { readonly status: "FAILED"; readonly attempts: number };

export const RATE_LIMITED_FOR_MS = 60 * 60_000;

export const SHORTEST_RETRY_MS = 1_000;

export function retry(
  classified: Classified,
  attempts: number,
  maxAttempts: number,
  runningForMs = 0,
): Retry {
  if (classified.kind === "rate_limited") {
    if (runningForMs > RATE_LIMITED_FOR_MS)
      return { status: "FAILED", attempts };
    const delayMs = Math.max(SHORTEST_RETRY_MS, classified.retryAfterMs);
    return { status: "QUEUED", attempts, delayMs };
  }
  if (classified.kind === "user" || classified.kind === "permanent") {
    return { status: "FAILED", attempts };
  }
  const next = attempts + 1;
  if (next >= maxAttempts) return { status: "FAILED", attempts: next };
  const delayMs = BACKOFF_MS[Math.min(next, BACKOFF_MS.length) - 1] ?? 0;
  return { status: "QUEUED", attempts: next, delayMs };
}
