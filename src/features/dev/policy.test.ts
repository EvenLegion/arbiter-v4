import { expect, test } from "vitest";
import { LEGACY_RANK_SYMBOLS } from "../nicknames/policy.ts";
import {
  stripPrefixSegments,
  transformNickname,
  transformReason,
} from "./policy.ts";

test("each transform has v3's audit reason", () => {
  expect(transformReason("strip-prefix")).toBe(
    "Development nickname strip-prefix",
  );
  expect(transformReason("reset")).toBe("Development nickname reset");
});

test.each([
  ["NVY | Pilot", "Pilot"],
  ["NVY | AIR | Pilot", "Pilot"],
  ["Pilot", "Pilot"],
])("stripPrefixSegments(%j) is %j", (value, expected) => {
  expect(stripPrefixSegments(value)).toBe(expected);
});

test("strip-prefix removes prefixes", () => {
  expect(transformNickname("strip-prefix", "NVY | Pilot", "Pilot")).toBe(
    "Pilot",
  );
});

test("strip-prefix keeps the current nickname when stripping would empty it", () => {
  expect(transformNickname("strip-prefix", "NVY |", "Ignored")).toBe("NVY |");
});

test("strip-suffix removes a trailing legacy rank symbol", () => {
  expect(
    transformNickname("strip-suffix", `Pilot ${LEGACY_RANK_SYMBOLS[0]}`, "x"),
  ).toBe("Pilot");
});

test("reset returns the trimmed stored base nickname", () => {
  expect(transformNickname("reset", "NVY | Pilot ★", "  RawPilot  ")).toBe(
    "RawPilot",
  );
});
