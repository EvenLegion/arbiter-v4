import { loadConfig } from "./config.ts";
import { registerGuildCommands } from "./discord/live/client.ts";
import { guildCommands } from "./discord/routes.ts";
import { routes } from "./features/index.ts";
import { createLog } from "./log.ts";

const config = loadConfig();
const log = createLog(config.logLevel);
const commands = guildCommands(routes, config);
if (config.discord.fake) {
  log.info(
    { commands: commands.map((command) => command.name) },
    "DISCORD_FAKE=1: guild commands not registered",
  );
} else {
  await registerGuildCommands({
    token: config.discord.token,
    guildId: config.guildId,
    commands,
    log,
  });
}
