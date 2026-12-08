import { expect, test } from "vitest";
import { defaultDecision } from "./policy.ts";

const hour = { actualSeconds: 3600, expectedMinutes: 60 };

test("exactly half the denominator is MERIT, one second less is NO_MERIT", () => {
  expect(defaultDecision(1800, hour)).toBe("MERIT");
  expect(defaultDecision(1799, hour)).toBe("NO_MERIT");
  const odd = { actualSeconds: 61, expectedMinutes: 60 };
  expect(defaultDecision(31, odd)).toBe("MERIT");
  expect(defaultDecision(30, odd)).toBe("NO_MERIT");
});

test("the denominator is the smaller of actual and expected", () => {
  const overran = { actualSeconds: 7200, expectedMinutes: 60 };
  expect(defaultDecision(1800, overran)).toBe("MERIT");
  expect(defaultDecision(1799, overran)).toBe("NO_MERIT");
  const short = { actualSeconds: 1200, expectedMinutes: 60 };
  expect(defaultDecision(600, short)).toBe("MERIT");
  expect(defaultDecision(599, short)).toBe("NO_MERIT");
});

test("zero duration is NO_MERIT", () => {
  const empty = { actualSeconds: 0, expectedMinutes: 60 };
  expect(defaultDecision(0, empty)).toBe("NO_MERIT");
  expect(defaultDecision(600, empty)).toBe("NO_MERIT");
});
