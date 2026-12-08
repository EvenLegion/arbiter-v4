import { DrizzleQueryError } from "drizzle-orm/errors";
import {
  type DestinationStream,
  type Logger,
  pino,
  type SerializedError,
  stdSerializers,
} from "pino";
import type { Config } from "./config.ts";

export type Log = Logger;

const MAX_DEPTH = 5;

function failedQueries(value: unknown, depth = 0): DrizzleQueryError[] {
  if (!(value instanceof Error) || depth > MAX_DEPTH) return [];
  const nested: unknown = Reflect.get(value, "errors");
  const children = [value.cause, ...(Array.isArray(nested) ? nested : [])];
  return [
    ...(value instanceof DrizzleQueryError ? [value] : []),
    ...children.flatMap((child) => failedQueries(child, depth + 1)),
  ];
}

const isSerialized = (value: unknown): value is SerializedError =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "message") === "string" &&
  typeof Reflect.get(value, "stack") === "string";

function scrubbed(
  serialized: SerializedError,
  scrub: (text: string) => string,
): SerializedError {
  serialized.message = scrub(serialized.message);
  serialized.stack = scrub(serialized.stack);
  Reflect.deleteProperty(serialized, "params");
  const nested: unknown = Reflect.get(serialized, "aggregateErrors");
  if (Array.isArray(nested)) {
    const children: unknown[] = nested;
    const scrubChild = (child: unknown) =>
      isSerialized(child) ? scrubbed(child, scrub) : child;
    Reflect.set(serialized, "aggregateErrors", children.map(scrubChild));
  }
  return serialized;
}

function serializeOne(value: unknown): unknown {
  if (!(value instanceof Error)) return value;
  const serialized = stdSerializers.err(value);
  const queries = failedQueries(value);
  if (queries.length === 0) return serialized;
  return scrubbed(serialized, (text) =>
    queries.reduce(
      (result, query) =>
        result.replaceAll(query.message, `Failed query: ${query.query}`),
      text,
    ),
  );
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
