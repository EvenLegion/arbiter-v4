import { describe, expect, it } from "vitest";
import { customId, parseCustomId } from "./custom-id.ts";

describe("custom IDs", () => {
  it.each([
    ["rank:browse", []],
    ["review:decide", ["42", "1000000000000000001", "MERIT"]],
    ["event-ping:send", [7]],
  ] as const)("round-trips %s %j", (route, args) => {
    expect(parseCustomId(customId(route, ...args))).toEqual({
      route,
      args: args.map(String),
    });
  });

  it("rejects one over 100 characters when built", () => {
    expect(customId("review:page", "x".repeat(88))).toHaveLength(100);
    expect(() => customId("review:page", "x".repeat(89))).toThrow(/100/);
  });

  it.each(["review:decide:", "review:decide::1", "Review:decide", "review"])(
    "rejects a malformed argument or route: %s",
    (raw) => {
      expect(parseCustomId(raw)).toBeNull();
    },
  );

  it("refuses an argument containing a colon", () => {
    expect(() => customId("review:decide", "a:b")).toThrow(/":"/);
  });
});
