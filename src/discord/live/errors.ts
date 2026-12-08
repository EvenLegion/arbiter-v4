import { DiscordAPIError, HTTPError, RateLimitError } from "discord.js";
import { DiscordError, type DiscordErrorKind } from "../port.ts";

export const FALLBACK_RETRY_AFTER_MS = 5_000;

const BY_CODE = new Map<number, DiscordErrorKind>([
  [10003, "unknown_channel"],
  [10007, "unknown_member"],
  [10008, "unknown_message"],
  [10013, "unknown_member"],
  [10015, "token_expired"],
  [10062, "token_expired"],
  [40060, "already_acknowledged"],
  [50001, "permission"],
  [50007, "cannot_dm"],
  [50013, "permission"],
  [50027, "token_expired"],
]);

function byStatus(status: number): DiscordErrorKind {
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  if (status === 401 || status === 403) return "permission";
  return "invalid";
}

function retryAfterOf(error: DiscordAPIError): number {
  const seconds: unknown = Reflect.get(error.rawError, "retry_after");
  return typeof seconds === "number"
    ? Math.ceil(seconds * 1000)
    : FALLBACK_RETRY_AFTER_MS;
}

function classified(
  kind: DiscordErrorKind,
  error: Error,
  retryAfterMs: () => number,
): DiscordError {
  return new DiscordError(
    kind,
    error.message,
    kind === "rate_limited"
      ? { retryAfterMs: retryAfterMs(), cause: error }
      : { cause: error },
  );
}

export function toDiscordError(error: unknown): unknown {
  if (error instanceof RateLimitError) {
    return classified("rate_limited", error, () =>
      Math.max(error.retryAfter, error.sublimitTimeout, 1),
    );
  }
  if (error instanceof DiscordAPIError) {
    const code = typeof error.code === "number" ? error.code : undefined;
    const kind =
      (code === undefined ? undefined : BY_CODE.get(code)) ??
      byStatus(error.status);
    return classified(kind, error, () => retryAfterOf(error));
  }
  if (error instanceof HTTPError) {
    return classified(
      byStatus(error.status),
      error,
      () => FALLBACK_RETRY_AFTER_MS,
    );
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new DiscordError("unavailable", "Discord did not answer in time", {
      cause: error,
    });
  }
  return error;
}

export async function mapped<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toDiscordError(error);
  }
}
