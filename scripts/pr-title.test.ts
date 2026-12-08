import { expect, it } from "vitest";
import { prTitleProblem } from "./pr-title.ts";

const branch = "av4-14-merits-give";

it.each([
  "feat(merits): add /staff merits give (AV4-14)",
  "fix: keep the reply when the DM fails (AV4-7)",
  "fix(router): log a failed error reply (STE-2019)",
  "build(ci): scaffold, tooling, CI and ./dev (AV4-01)",
  "docs: describe the workflow with GitHub and gh only",
])("accepts %s", (title) => {
  expect(prTitleProblem(title, branch)).toBeUndefined();
});

it.each([
  "Add /staff merits give (AV4-14)",
  "feature(merits): add /staff merits give (AV4-14)",
  "feat(merits): add /staff merits give",
  "fix(router): log a failed error reply (ABC-2019)",
  "refactor(actions): split the store",
  "feat(Merits): add /staff merits give (AV4-14)",
  "feat(merits):add /staff merits give (AV4-14)",
  "feat(merits): add /staff merits give (AV4-14) later",
  "",
])("rejects %j", (title) => {
  expect(prTitleProblem(title, branch)).toMatch(/Conventional Commit/);
});

it("exempts the version PR", () => {
  expect(
    prTitleProblem("Version Packages", "changeset-release/main"),
  ).toBeUndefined();
});
