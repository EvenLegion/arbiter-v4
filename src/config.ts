import { z } from "zod";
import { TIERS, type Tier } from "./features/rank/policy.ts";

const FAKE_ID = "0";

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

export const badgeEmojiEnvName = (tier: Tier): string =>
  `MERIT_BADGE_${tier.levelName.toUpperCase().replace(/\s+/g, "_")}_${tier.section}_EMOJI_ID`;

const badgeEmojis = Object.fromEntries(
  TIERS.map((tier) => [badgeEmojiEnvName(tier), snowflake]),
);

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
    EVENT_TRACKING_INTERVAL_SECONDS: optional(z.coerce.number().int().min(1)),
    EVENT_FEEDBACK_FORM_URL: optional(z.url()),
    LGN_SALUTE_EMOJI_ID: snowflake,
    ...badgeEmojis,
  })
  .superRefine((env, context) => {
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
  };
  readonly events: {
    readonly pingRoleId: string;
    readonly trackingIntervalSeconds: number;
    readonly feedbackFormUrl: string | undefined;
    readonly saluteEmojiId: string | undefined;
  };
  readonly badges: {
    readonly emojiIds: ReadonlyMap<number, string>;
  };
};

const id = (value: string | undefined) => value ?? FAKE_ID;

export class ConfigError extends Error {}

export function loadConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (issue) => `  ${issue.path.join(".")} ${issue.message}`,
    );
    throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}`);
  }
  const vars = parsed.data;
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
    },
    events: {
      pingRoleId: id(vars.EVENT_PING_ROLE_ID),
      trackingIntervalSeconds: vars.EVENT_TRACKING_INTERVAL_SECONDS ?? 60,
      feedbackFormUrl: vars.EVENT_FEEDBACK_FORM_URL,
      saluteEmojiId: vars.LGN_SALUTE_EMOJI_ID,
    },
    badges: {
      emojiIds: new Map(
        TIERS.flatMap((tier) => {
          const emojiId: unknown = Reflect.get(vars, badgeEmojiEnvName(tier));
          return typeof emojiId === "string" ? [[tier.tier, emojiId]] : [];
        }),
      ),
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
