import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  type DestinationStream,
  type Logger,
  pino,
  stdSerializers,
} from "pino";
import type { Config } from "./config.ts";

export type Log = Logger;

const MAX_CAUSES = 5;

function failedQueries(error: Error): DrizzleQueryError[] {
  const found: DrizzleQueryError[] = [];
  let current: unknown = error;
  for (let depth = 0; current instanceof Error && depth < MAX_CAUSES; depth++) {
    if (current instanceof DrizzleQueryError) found.push(current);
    current = current.cause;
  }
  return found;
}

function serializeOne(value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const serialized = stdSerializers.err(value);
  const queries = failedQueries(value);
  if (queries.length === 0) return serialized;
  const scrub = (text: string) =>
    queries.reduce(
      (scrubbed, query) =>
        scrubbed.replaceAll(query.message, `Failed query: ${query.query}`),
      text,
    );
  serialized.message = scrub(serialized.message);
  serialized.stack = scrub(serialized.stack);
  Reflect.deleteProperty(serialized, "params");
  return serialized;
}

export const serializeError = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(serializeOne) : serializeOne(value);

export function createLog(
  level: Config["logLevel"],
  destination?: DestinationStream,
): Log {
  const options = { level, base: null, serializers: { err: serializeError } };
  return destination === undefined ? pino(options) : pino(options, destination);
}
