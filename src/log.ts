import { pino, type Logger } from "pino";
import type { Config } from "./config.ts";

export type Log = Logger;

export function createLog(level: Config["logLevel"]): Log {
  return pino({ level, base: null });
}
