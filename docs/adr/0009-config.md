# 0009: One validated config module, a short `.env`

Status: accepted 2026-12-08.

## Context

v3's `.env.example` has well over 200 variables: Redis, the API, observability, and a role ID and emoji per division that the seed script copies into the `Division` table. Config is validated in several modules, and the dev commands are gated by `NODE_ENV`.

## Decision

- `src/config.ts` parses `process.env` once with zod and exports a typed `Config`. Nothing else reads `process.env`; the lint rule `arbiter/no-direct-env` enforces it. Handlers get config from `app.config`; tests build a `Config` object directly.
- Variables keep v3's names where the meaning is unchanged, so production's `.env` carries over by deleting lines.

| Group             | Variables                                                                                                                                                         |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core              | `DATABASE_URL`, `DISCORD_TOKEN`, `DISCORD_GUILD_ID`, `LOG_LEVEL`                                                                                                  |
| Dev only          | `DEV_GUILD_ID`, `DB_TEST_ADMIN_URL` (admin URL of the server used for test databases), `DISCORD_FAKE` ([ADR 0011](0011-dev-environment.md))                                                                             |
| Channels          | `WELCOME_CHANNEL_ID`, `WELCOME_RULES_CHANNEL_ID`, `WELCOME_RECRUITMENT_CHANNEL_ID`, `WELCOME_CHARTER_CHANNEL_ID`, `WELCOME_NEW_PLAYERS_CHANNEL_ID`, `BOT_REQUESTS_CHANNEL_ID`, `EVENT_TRACKING_CHANNEL_ID`, `EVENT_PING_CHANNEL_ID`, `ERROR_CHANNEL_ID` (optional; empty posts nothing) |
| Events            | `EVENT_PING_ROLE_ID`, `EVENT_TRACKING_INTERVAL_SECONDS` (default 60), `EVENT_FEEDBACK_FORM_URL` (optional; `{event}` in it becomes the event name), `LGN_SALUTE_EMOJI_ID` (optional)                       |

| Channels          | `WELCOME_CHANNEL_ID`, `WELCOME_RULES_CHANNEL_ID`, `WELCOME_RECRUITMENT_CHANNEL_ID`, `WELCOME_CHARTER_CHANNEL_ID`, `WELCOME_NEW_PLAYERS_CHANNEL_ID`, `BOT_REQUESTS_CHANNEL_ID`, `EVENT_TRACKING_CHANNEL_ID`, `EVENT_PING_CHANNEL_ID` |
| Events            | `EVENT_PING_ROLE_ID`, `EVENT_TRACKING_INTERVAL_SECONDS` (default 60, at least 10: the tracker checks every 5 s and credits one interval per check), `EVENT_FEEDBACK_FORM_URL`, `EVENT_FEEDBACK_FORM_URL` (optional; `{event}` in it becomes the event name), `LGN_SALUTE_EMOJI_ID` (optional)                       |
| Badges (optional) | `MERIT_BADGE_<LEVEL>_<SECTION>_ROLE_ID` (36), `MERIT_BADGE_DIVIDER_ROLE_ID`, `MERIT_BADGE_<LEVEL>_<SECTION>_EMOJI_ID` (36), parsed by pattern with v3's validation rules |

- Division role IDs, emoji and prefixes live only in the `Division` table. Capabilities and name-change reviewer pings look divisions up by code (`CENT`, `OPT`, `SEC`, `CMD`, `TIR`) or kind (`STAFF`). Production's table already holds production's IDs. The dev database gets the dev guild's IDs from `db/seed/dev-guild.ts`, a committed file (role IDs are not secrets). Tests use made-up IDs from fixtures. That is how dev and production mappings stay apart: they are different databases.
- The division table is cached in memory at startup and refreshed hourly and on a lookup miss.
- Gone: every `REDIS_*`, `API_*`, observability, per-division and log-file variable, `NODE_ENV`, `MEMBER_ROLE_SYNC_DEBOUNCE_MS`, `EVENT_MERIT_DEFAULT_MIN_ATTENDANCE_PCT`, the review page sizes (now constants).
- `/dev` commands exist only when `DEV_GUILD_ID` is set and equals `DISCORD_GUILD_ID`, and every run checks the interaction's guild ID against `DEV_GUILD_ID`. Production's `.env` never sets it.
- Logs are JSON lines on stdout (pino). Every line written while an action runs carries its `ref` (`A-<id>`).
- `pnpm check:env` fails when `.env.example` and the zod schema list different variables.

## Consequences

- `./dev fake` needs only `DATABASE_URL`; a live start also needs the token, the guild ID, the channel IDs and `EVENT_PING_ROLE_ID`. The tests need none.
- Changing a division's role is a row update, not a deploy.
