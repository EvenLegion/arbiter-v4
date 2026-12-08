import { describe, expect, it } from "vitest";
import { roleDifference } from "./members.ts";

describe("roleDifference", () => {
  it("lists the roles added and removed", () => {
    expect(roleDifference(["a", "b"], ["b", "c", "d"])).toEqual({
      added: ["c", "d"],
      removed: ["a"],
    });
  });

  it("is null when only the order or nothing changed", () => {
    expect(roleDifference(["a", "b"], ["b", "a"])).toBeNull();
    expect(roleDifference([], [])).toBeNull();
  });
});
