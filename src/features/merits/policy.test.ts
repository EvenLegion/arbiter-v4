import { describe, expect, test } from "vitest";
import {
  historyPage,
  mayReadHistory,
  pageCount,
  pageRequest,
} from "./policy.ts";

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
    const request = pageRequest([OTHER, "2"]);
    expect(request).toEqual({ targetUserId: OTHER, page: 2 });
    const target = request?.targetUserId ?? "";
    expect(mayReadHistory({ userId: MEMBER, staff: false }, target)).toBe(
      false,
    );
    expect(mayReadHistory({ userId: MEMBER, staff: true }, target)).toBe(true);
    expect(mayReadHistory({ userId: OTHER, staff: false }, target)).toBe(true);
  });

  test("a page button without a member or page is not a request", () => {
    expect(pageRequest([])).toBeNull();
    expect(pageRequest(["someone", "2"])).toBeNull();
    expect(pageRequest([MEMBER, "two"])).toBeNull();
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
