import type { Cause } from "./outcome.ts";

export class StepFailed extends Error {
  override readonly name = "StepFailed";
  readonly label: string;
  readonly reason: Cause;

  constructor(label: string, reason: Cause) {
    super(`Required step "${label}" did not complete`);
    this.label = label;
    this.reason = reason;
  }
}

export class Stopping extends Error {
  override readonly name = "Stopping";
}

export class LeaseLost extends Error {
  override readonly name = "LeaseLost";
}

export class Cancelled extends Error {
  override readonly name = "Cancelled";
}

export class Reschedule extends Error {
  override readonly name = "Reschedule";
  readonly delayMs: number;

  constructor(delayMs: number) {
    super("Some items will be tried again");
    this.delayMs = delayMs;
  }
}

export const isInterrupt = (error: unknown): boolean =>
  error instanceof StepFailed ||
  error instanceof Stopping ||
  error instanceof LeaseLost ||
  error instanceof Cancelled ||
  error instanceof Reschedule;
