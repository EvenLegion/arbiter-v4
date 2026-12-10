import { describe, expect, test } from "vitest";
import {
  checkGive,
  GIVE_REFUSALS,
  historyPage,
  mayReadHistory,
  pageCount,
} from "./policy.ts";
import { MERIT_CONTROLS } from "./controls.ts";

const MEMBER = "100000000000000001";
const OTHER = "100000000000000002";

describe("who may read whose history", () => {
  test.each([
    ["a member their own", { userId: MEMBER, staff: false }, MEMBER, true],
    [
      "a member never another's",
      { userId: MEMBER, staff: false },
      OTHER,
      false,
    ],
    ["staff their own", { userId: MEMBER, staff: true }, MEMBER, true],
    ["staff anyone", { userId: MEMBER, staff: true }, OTHER, true],
  ] as const)("%s", (_name, reader, target, allowed) => {
    expect(mayReadHistory(reader, target)).toBe(allowed);
  });

  test("the same rule on paging", () => {
    const [target, page] = MERIT_CONTROLS.page.read([OTHER, "2"]);
    expect(page).toBe(2);
    expect(mayReadHistory({ userId: MEMBER, staff: false }, target)).toBe(
      false,
    );
    expect(mayReadHistory({ userId: MEMBER, staff: true }, target)).toBe(true);
    expect(mayReadHistory({ userId: OTHER, staff: false }, target)).toBe(true);
  });

  test("a page button without a member or page is not a request", () => {
    for (const args of [[], ["someone", "2"], [MEMBER, "two"]]) {
      expect(() => MERIT_CONTROLS.page.read(args)).toThrow(
        expect.objectContaining({ name: "UserError" }),
      );
    }
  });
});

describe("pages", () => {
  test.each([
    [0, 1],
    [5, 1],
    [6, 2],
    [26, 6],
  ])("%s awards fill %s pages", (awards, pages) => {
    expect(pageCount(awards)).toBe(pages);
  });

  test.each([
    [1, 3, 1],
    [3, 3, 3],
    [0, 3, 1],
    [4, 3, 3],
    [2.5, 3, 1],
  ])("page %s of %s shows page %s", (requested, pages, page) => {
    expect(historyPage(requested, pages)).toBe(page);
  });
});

describe("the refusals of /staff merits give", () => {
  const now = new Date("2026-06-10T12:00:00.000Z");
  const member = { isBot: false };
  const manual = { isManualAwardable: true };
  const daysAgo = (days: number, extraMs = 0) => ({
    createdAt: new Date(now.getTime() - days * 86_400_000 - extraMs),
  });
  const base = { actor: member, target: member, type: manual, now };

  test.each([
    [
      "a type that cannot be given by hand",
      { type: { isManualAwardable: false } },
      GIVE_REFUSALS.manual,
    ],
    ["an unknown type", { type: null }, GIVE_REFUSALS.type],
    [
      "an event older than 5 days",
      { event: daysAgo(5, 1) },
      GIVE_REFUSALS.stale,
    ],
    ["an event that does not exist", { event: null }, GIVE_REFUSALS.event],
    ["a bot", { target: { isBot: true } }, GIVE_REFUSALS.bot],
    ["someone not in the server", { target: null }, GIVE_REFUSALS.target],
  ])("refuses %s", (_, change, refusal) => {
    expect(checkGive({ ...base, event: undefined, ...change }).refusal).toBe(
      refusal,
    );
  });

  test.each([
    ["no event", undefined],
    ["an event exactly 5 days old", daysAgo(5)],
  ])("accepts %s", (_, event) => {
    expect(checkGive({ ...base, event }).refusal).toBeNull();
  });
});
