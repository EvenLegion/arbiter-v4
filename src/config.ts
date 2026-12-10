import { z } from "zod";
import { TIERS, type Tier } from "./features/rank/policy.ts";

const FAKE_ID = "0";

const TRACKING_INTERVAL_FLOOR =
  "must be at least 10: attendance is checked every 5 seconds and each check credits one interval, so a shorter interval undercounts";

const DEFAULT_TEST_ADMIN_URL =
  "postgres://postgres:postgres@localhost:54329/postgres";

const blankIsUnset = (value: unknown) => (value === "" ? undefined : value);

const optional = <Schema extends z.ZodType>(schema: Schema) =>
  z.preprocess(blankIsUnset, schema.optional());

const snowflake = optional(
  z.string().regex(/^\d{17,20}$/, "must be a Discord ID (17 to 20 digits)"),
);

const liveOnly = {
  DISCORD_TOKEN: optional(z.string()),
  DISCORD_GUILD_ID: snowflake,
  WELCOME_CHANNEL_ID: snowflake,
  WELCOME_RULES_CHANNEL_ID: snowflake,
  WELCOME_RECRUITMENT_CHANNEL_ID: snowflake,
  WELCOME_CHARTER_CHANNEL_ID: snowflake,
  WELCOME_NEW_PLAYERS_CHANNEL_ID: snowflake,
  BOT_REQUESTS_CHANNEL_ID: snowflake,
  EVENT_TRACKING_CHANNEL_ID: snowflake,
  EVENT_PING_CHANNEL_ID: snowflake,
  EVENT_PING_ROLE_ID: snowflake,
};

const badgeEnvName = (tier: Tier, kind: "ROLE" | "EMOJI"): string =>
  `MERIT_BADGE_${tier.levelName.toUpperCase().replace(/\s+/g, "_")}_${tier.section}_${kind}_ID`;

export const badgeEmojiEnvName = (tier: Tier): string =>
  badgeEnvName(tier, "EMOJI");

export const badgeRoleEnvName = (tier: Tier): string =>
  badgeEnvName(tier, "ROLE");

const BADGE_DIVIDER_ENV_NAME = "MERIT_BADGE_DIVIDER_ROLE_ID";

const BADGE_ENV_PATTERN = /^MERIT_BADGE_\w+_(?:ROLE|EMOJI)_ID$/;

const badgeVariables = Object.fromEntries(
  TIERS.flatMap((tier) => [
    [badgeRoleEnvName(tier), snowflake],
    [badgeEmojiEnvName(tier), snowflake],
  ]),
);

function badgeRoleIssues(env: Record<string, unknown>): [string, string][] {
  const owners = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) {
    const other = name.endsWith("_ROLE_ID") && !name.startsWith("MERIT_BADGE_");
    if (other && typeof value === "string" && !owners.has(value)) {
      owners.set(value, name);
    }
  }
  const issues: [string, string][] = [];
  for (const name of [...TIERS.map(badgeRoleEnvName), BADGE_DIVIDER_ENV_NAME]) {
    const roleId: unknown = Reflect.get(env, name);
    if (typeof roleId !== "string") continue;
    const owner = owners.get(roleId);
    if (owner === undefined) owners.set(roleId, name);
    else issues.push([name, `uses the same role ID as ${owner}`]);
  }
  return issues;
}

export const envSchema = z
  .object({
    DATABASE_URL: z.url(),
    LOG_LEVEL: optional(
      z.enum(["trace", "debug", "info", "warn", "error", "silent"]),
    ),
    DISCORD_FAKE: optional(z.enum(["0", "1"])),
    DEV_GUILD_ID: snowflake,
    DB_TEST_ADMIN_URL: optional(z.url()),
    ...liveOnly,
    EVENT_TRACKING_INTERVAL_SECONDS: optional(
      z.coerce.number().int().min(10, TRACKING_INTERVAL_FLOOR),
    ),
    EVENT_FEEDBACK_FORM_URL: optional(z.url()),
    LGN_SALUTE_EMOJI_ID: snowflake,
    ERROR_CHANNEL_ID: snowflake,
    ERROR_PING_ROLE_ID: snowflake,
    ...badgeVariables,
    [BADGE_DIVIDER_ENV_NAME]: snowflake,
  })
  .superRefine((env, context) => {
    for (const [name, message] of badgeRoleIssues(env)) {
      context.addIssue({ code: "custom", path: [name], message });
    }
    if (env.DISCORD_FAKE === "1") return;
    for (const name of Object.keys(liveOnly)) {
      if (Reflect.get(env, name) === undefined) {
        context.addIssue({
          code: "custom",
          path: [name],
          message: "is required unless DISCORD_FAKE=1",
        });
      }
    }
  });

export const ENV_NAMES: readonly string[] = Object.keys(envSchema.shape);

export type Config = {
  readonly databaseUrl: string;
  readonly logLevel: z.infer<typeof envSchema>["LOG_LEVEL"] & string;
  readonly discord:
    { readonly fake: true } | { readonly fake: false; readonly token: string };
  readonly guildId: string;
  readonly devGuildId: string | undefined;
  readonly channels: {
    readonly welcome: string;
    readonly welcomeRules: string;
    readonly welcomeRecruitment: string;
    readonly welcomeCharter: string;
    readonly welcomeNewPlayers: string;
    readonly botRequests: string;
    readonly eventTracking: string;
    readonly eventPing: string;
    readonly error: string | undefined;
  };
  readonly errorPingRoleId: string | undefined;
  readonly events: {
    readonly pingRoleId: string;
    readonly trackingIntervalSeconds: number;
    readonly feedbackFormUrl: string | undefined;
    readonly saluteEmojiId: string | undefined;
  };
  readonly badges: {
    readonly emojiIds: ReadonlyMap<number, string>;
    readonly roleIds: ReadonlyMap<number, string>;
    readonly dividerRoleId: string | null;
  };
};

const id = (value: string | undefined) => value ?? FAKE_ID;

export class ConfigError extends Error {}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Config {
  const parsed = envSchema.safeParse(env);
  const unknown = Object.entries(env).flatMap(([name, value]) =>
    BADGE_ENV_PATTERN.test(name) &&
    !ENV_NAMES.includes(name) &&
    blankIsUnset(value) !== undefined
      ? [`  ${name} names no badge tier`]
      : [],
  );
  if (!parsed.success || unknown.length > 0) {
    const lines = (parsed.error?.issues ?? []).map(
      (issue) => `  ${issue.path.join(".")} ${issue.message}`,
    );
    throw new ConfigError(
      `Invalid configuration:\n${[...lines, ...unknown].join("\n")}`,
    );
  }
  const vars = parsed.data;
  const tierIds = (envName: (tier: Tier) => string) =>
    new Map(
      TIERS.flatMap((tier) => {
        const value: unknown = Reflect.get(vars, envName(tier));
        return typeof value === "string" ? [[tier.tier, value] as const] : [];
      }),
    );
  return {
    databaseUrl: vars.DATABASE_URL,
    logLevel: vars.LOG_LEVEL ?? "info",
    discord:
      vars.DISCORD_FAKE === "1"
        ? { fake: true }
        : { fake: false, token: vars.DISCORD_TOKEN ?? "" },
    guildId: id(vars.DISCORD_GUILD_ID),
    devGuildId: vars.DEV_GUILD_ID,
    channels: {
      welcome: id(vars.WELCOME_CHANNEL_ID),
      welcomeRules: id(vars.WELCOME_RULES_CHANNEL_ID),
      welcomeRecruitment: id(vars.WELCOME_RECRUITMENT_CHANNEL_ID),
      welcomeCharter: id(vars.WELCOME_CHARTER_CHANNEL_ID),
      welcomeNewPlayers: id(vars.WELCOME_NEW_PLAYERS_CHANNEL_ID),
      botRequests: id(vars.BOT_REQUESTS_CHANNEL_ID),
      eventTracking: id(vars.EVENT_TRACKING_CHANNEL_ID),
      eventPing: id(vars.EVENT_PING_CHANNEL_ID),
      error: vars.ERROR_CHANNEL_ID,
    },
    errorPingRoleId: vars.ERROR_PING_ROLE_ID,
    events: {
      pingRoleId: id(vars.EVENT_PING_ROLE_ID),
      trackingIntervalSeconds: vars.EVENT_TRACKING_INTERVAL_SECONDS ?? 60,
      feedbackFormUrl: vars.EVENT_FEEDBACK_FORM_URL,
      saluteEmojiId: vars.LGN_SALUTE_EMOJI_ID,
    },
    badges: {
      emojiIds: tierIds(badgeEmojiEnvName),
      roleIds: tierIds(badgeRoleEnvName),
      dividerRoleId: vars.MERIT_BADGE_DIVIDER_ROLE_ID ?? null,
    },
  };
}

export function testAdminUrl(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return blankIsUnset(env.DB_TEST_ADMIN_URL) === undefined
    ? DEFAULT_TEST_ADMIN_URL
    : z.url().parse(env.DB_TEST_ADMIN_URL);
}
