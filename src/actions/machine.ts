import type { actionStatus } from "../db/schema/index.ts";

export type ActionStatus = (typeof actionStatus.enumValues)[number];

export type Origin = ActionStatus | "new";

export const TERMINAL: readonly ActionStatus[] = [
  "SUCCEEDED",
  "PARTIAL",
  "FAILED",
  "CANCELLED",
];

const TRANSITIONS: Record<Origin, readonly ActionStatus[]> = {
  new: ["RUNNING", "QUEUED"],
  QUEUED: ["RUNNING", "CANCELLED"],
  RUNNING: ["SUCCEEDED", "PARTIAL", "FAILED", "QUEUED", "CANCELLED"],
  SUCCEEDED: [],
  PARTIAL: [],
  FAILED: ["QUEUED"],
  CANCELLED: [],
};

export function canTransition(from: Origin, to: ActionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: Origin, to: ActionStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`An action cannot move from ${from} to ${to}`);
  }
}
