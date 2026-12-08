import { loadConfig } from "./config.ts";
import { migrate } from "./db/migrate.ts";
import { createLog } from "./log.ts";

const config = loadConfig();
const log = createLog(config.logLevel);
const migrated = await migrate(config.databaseUrl);
log.info(
  {
    adopted: migrated.adopted,
    applied: migrated.applied,
    ahead: migrated.ahead,
  },
  "Database migrated",
);
