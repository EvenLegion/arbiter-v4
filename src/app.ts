import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import type { Discord } from "./discord/port.ts";
import type { Log } from "./log.ts";

export interface App {
  readonly config: Config;
  readonly clock: Clock;
  readonly log: Log;
  readonly discord: Discord;
}
