import { loadConfig } from "./config.ts";
import { createLog } from "./log.ts";

const config = loadConfig();
const log = createLog(config.logLevel);

log.info(
  { discord: config.discord.fake ? "fake" : "live" },
  "Configuration loaded. The bot itself is wired in AV4-05.",
);
