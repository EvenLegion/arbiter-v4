import { DiscordAPIError, HTTPError, RateLimitError } from "discord.js";
import { describe, expect, it } from "vitest";
import { DiscordError } from "../port.ts";
import { FALLBACK_RETRY_AFTER_MS, toDiscordError } from "./errors.ts";

const apiError = (code: number, status: number, extra: object = {}) =>
  new DiscordAPIError(
    { code, message: `code ${code}`, ...extra },
    code,
    status,
    "PUT",
    "https://discord.com/api/v10/test",
    { body: undefined },
  );

const rateLimit = (retryAfter: number, sublimitTimeout = 0) =>
  new RateLimitError({
    timeToReset: retryAfter,
    limit: 1,
    method: "PATCH",
    hash: "hash",
    url: "https://discord.com/api/v10/channels/1",
    route: "/channels/:id",
    majorParameter: "1",
    global: false,
    retryAfter,
    sublimitTimeout,
    scope: "shared",
  });

const kindOf = (error: unknown) => {
  const mapped = toDiscordError(error);
  if (!(mapped instanceof DiscordError)) throw new Error("not mapped");
  return { kind: mapped.kind, retryAfterMs: mapped.retryAfterMs };
};

describe("toDiscordError", () => {
  it.each([
    ["Missing Permissions", apiError(50013, 403), "permission"],
    ["Unknown Member", apiError(10007, 404), "unknown_member"],
    ["Cannot send messages to this user", apiError(50007, 403), "cannot_dm"],
    ["Already acknowledged", apiError(40060, 400), "already_acknowledged"],
    ["Unknown interaction", apiError(10062, 404), "token_expired"],
    ["Invalid form body", apiError(50035, 400), "invalid"],
    ["5xx", new HTTPError(502, "Bad Gateway", "GET", "/x", {}), "unavailable"],
  ])("maps %s", (_name, error, kind) => {
    expect(kindOf(error)).toEqual({ kind, retryAfterMs: undefined });
  });

  it("maps a rate limit with its wait, never without one", () => {
    expect(kindOf(rateLimit(30_000))).toEqual({
      kind: "rate_limited",
      retryAfterMs: 30_000,
    });
    expect(kindOf(rateLimit(1_000, 600_000)).retryAfterMs).toBe(600_000);
    expect(kindOf(rateLimit(0)).retryAfterMs).toBe(1);
    expect(kindOf(apiError(0, 429, { retry_after: 12.5 }))).toEqual({
      kind: "rate_limited",
      retryAfterMs: 12_500,
    });
    expect(kindOf(apiError(0, 429)).retryAfterMs).toBe(FALLBACK_RETRY_AFTER_MS);
  });

  it("leaves errors that are not Discord's alone", () => {
    const error = new Error("boom");
    expect(toDiscordError(error)).toBe(error);
  });
});
