import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { errorText } from "../actions/errors.ts";
import type { Incident } from "./render.ts";

export const EXIT_POST_MS = 3_000;

const CAUSE_LIMIT = 200;

export function packageVersion(): string {
  const text = readFileSync(new URL("../../package.json", import.meta.url), {
    encoding: "utf8",
  });
  return z.object({ version: z.string() }).parse(JSON.parse(text)).version;
}

export const readyIncident = (version: string): Incident => ({
  key: `ready:${version}`,
  severity: "info",
  title: `Arbiter ${version} is ready.`,
});

export const stoppingIncident = (
  version: string,
  handedBack: number,
): Incident => ({
  key: `stopping:${version}`,
  severity: "info",
  nonce: randomUUID(),
  title: `Arbiter ${version} is stopping. Handed back ${handedBack} ${handedBack === 1 ? "action" : "actions"}.`,
});

export function crashCause(error: unknown): string {
  const name =
    error instanceof Error ? error.constructor.name || error.name : "Error";
  const [line = ""] = errorText(error).split(/\r\n|\r|\n/);
  const cause = `${name}: ${line}`;
  return cause.length <= CAUSE_LIMIT
    ? cause
    : `${cause.slice(0, CAUSE_LIMIT - 1)}…`;
}

export const crashIncident = (version: string, error: unknown): Incident => ({
  key: `crash:${version}`,
  severity: "error",
  title: `Arbiter ${version} crashed: ${crashCause(error)}. It will restart.`,
});
