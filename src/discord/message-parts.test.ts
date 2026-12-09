import { expect, test } from "vitest";
import { clip } from "./message-parts.ts";

test("clip keeps text at its limit and ends clipped text at the limit, marker included", () => {
  expect(clip("abcde", 5)).toBe("abcde");
  expect(clip("abcdef", 5)).toBe("abcd…");
  expect(clip("abcdefgh", 5, "...")).toBe("ab...");
  expect(clip("abcdef", 5, "")).toBe("abcde");
});
