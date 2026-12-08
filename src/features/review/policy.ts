import type { eventReviewDecisionKind } from "../../db/schema/index.ts";

export type Decision = (typeof eventReviewDecisionKind.enumValues)[number];

export interface Durations {
  readonly actualSeconds: number;
  readonly expectedMinutes: number | null;
}

export function durationSeconds(
  startedAt: Date | null,
  endedAt: Date | null,
): number {
  if (startedAt === null || endedAt === null) return 0;
  return Math.max(
    0,
    Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000),
  );
}

export function meritDenominator(durations: Durations): number {
  const { actualSeconds, expectedMinutes } = durations;
  return expectedMinutes === null
    ? actualSeconds
    : Math.min(actualSeconds, expectedMinutes * 60);
}

export function meritThreshold(durations: Durations): number | null {
  const denominator = meritDenominator(durations);
  return denominator > 0 ? Math.ceil(denominator / 2) : null;
}

export function defaultDecision(
  attendedSeconds: number,
  durations: Durations,
): Decision {
  const threshold = meritThreshold(durations);
  return threshold !== null && attendedSeconds >= threshold
    ? "MERIT"
    : "NO_MERIT";
}

export const REVIEW_PAGE_SIZE = 10;
