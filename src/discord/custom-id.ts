export const CUSTOM_ID_MAX_LENGTH = 100;

export type RouteId = `${string}:${string}`;

export interface ParsedCustomId {
  readonly route: RouteId;
  readonly args: readonly string[];
}

const NAME = /^[a-z][a-z0-9-]*$/;
const ARG = /^[^:]+$/;

export function isRouteId(value: string): value is RouteId {
  const parts = value.split(":");
  return parts.length === 2 && parts.every((part) => NAME.test(part));
}

export function customId(
  route: RouteId,
  ...args: readonly (string | number)[]
): string {
  if (!isRouteId(route)) {
    throw new Error(`Custom ID route "${String(route)}" is not feature:action`);
  }
  const values = args.map(String);
  const bad = values.find((value) => !ARG.test(value));
  if (bad !== undefined) {
    throw new Error(`Custom ID argument "${bad}" is empty or contains ":"`);
  }
  const built = [route, ...values].join(":");
  if (built.length > CUSTOM_ID_MAX_LENGTH) {
    throw new Error(
      `Custom ID is ${built.length} characters; the limit is ${CUSTOM_ID_MAX_LENGTH}: ${built}`,
    );
  }
  return built;
}

export function parseCustomId(raw: string): ParsedCustomId | null {
  if (raw.length > CUSTOM_ID_MAX_LENGTH) return null;
  const [feature = "", action = "", ...args] = raw.split(":");
  const route = `${feature}:${action}` as const;
  if (!isRouteId(route) || !args.every((arg) => ARG.test(arg))) return null;
  return { route, args };
}
