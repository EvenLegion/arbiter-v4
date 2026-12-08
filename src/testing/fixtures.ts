import {
  DIVISIONS,
  type DivisionCode,
  type RoleIds,
} from "../../db/seed/reference.ts";
import type { event, merit, user } from "../db/schema/index.ts";
import type { Member } from "../discord/port.ts";

export type NewUser = typeof user.$inferInsert;
export type NewAward = typeof merit.$inferInsert;
export type NewEvent = typeof event.$inferInsert;

let last = 0;
const next = () => ++last;

export const snowflake = (n: number): string =>
  (100_000_000_000_000_000n + BigInt(n)).toString();

export const TEST_ROLE_IDS: RoleIds = Object.fromEntries(
  DIVISIONS.map((division, index) => [division.code, snowflake(900 + index)]),
);

export const testRoleId = (code: DivisionCode): string =>
  TEST_ROLE_IDS[code] ?? "";

export function buildUser(overrides: Partial<NewUser> = {}): NewUser {
  const n = next();
  return {
    discordUserId: snowflake(n),
    discordUsername: `user${n}`,
    discordNickname: `User ${n}`,
    discordAvatarUrl: "",
    ...overrides,
  };
}

export function buildMember(overrides: Partial<Member> = {}): Member {
  const n = next();
  return {
    userId: snowflake(n),
    username: `user${n}`,
    globalName: null,
    nickname: null,
    roleIds: [],
    isBot: false,
    avatarUrl: "",
    isOwner: false,
    ...overrides,
  };
}

export function buildAward(
  required: Pick<NewAward, "userId" | "awardedByUserId" | "meritTypeId">,
  overrides: Partial<NewAward> = {},
): NewAward {
  return { reason: null, ...required, ...overrides };
}

export function buildEvent(
  required: Pick<NewEvent, "hostUserId" | "eventTierId">,
  overrides: Partial<NewEvent> = {},
): NewEvent {
  const n = next();
  return {
    threadId: snowflake(500_000 + n),
    name: `Op ${n}`,
    expectedEventDuration: 60,
    ...required,
    ...overrides,
  };
}
