import { prTitleProblem } from "./pr-title.ts";

const problem = prTitleProblem(
  process.env.PR_TITLE ?? "",
  process.env.HEAD_REF ?? "",
);

if (problem !== undefined) {
  console.error(problem);
  process.exit(1);
}
