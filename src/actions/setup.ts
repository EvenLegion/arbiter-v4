import type { Incidents } from "../incidents/reporter.ts";
import { SetupError } from "./errors.ts";

export interface SetupProblem {
  readonly what: string;
  readonly where: string;
}

export function setupProblem(
  incidents: Incidents,
  problem: SetupProblem,
): SetupError {
  const status = incidents.status();
  const told =
    status.configured &&
    status.suspendedSince === null &&
    status.refusedAt === null;
  incidents.report({
    key: `setup:${problem.what}`,
    severity: "error",
    title: `Setup problem: ${problem.what}`,
    todo: problem.where,
  });
  return new SetupError(
    `This needs a change to my setup: ${problem.what}.`,
    told ? "I told the bot's owner." : "Tell the bot's owner.",
  );
}
