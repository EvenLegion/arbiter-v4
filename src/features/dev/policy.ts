import type { Member } from "../../discord/port.ts";
import type { RoleDivision } from "../divisions/policy.ts";
import { baseNicknameFor } from "../members/policy.ts";
import {
  NICKNAME_MAX_LENGTH,
  stripLegacyRankSymbol,
  type PrefixDivision,
  type SyncRow,
  type SyncUser,
} from "../nicknames/policy.ts";

export const TRANSFORMS = ["strip-prefix", "strip-suffix", "reset"] as const;

export type Transform = (typeof TRANSFORMS)[number];

export const transformReason = (transform: Transform): string =>
  `Development nickname ${transform}`;

export function stripPrefixSegments(value: string): string {
  return value
    .trim()
    .replace(/^(?:[^|]+\|\s*)+/u, "")
    .trim();
}

export function transformNickname(
  transform: Transform,
  current: string,
  baseNickname: string,
): string {
  if (transform === "strip-prefix") {
    const stripped = stripPrefixSegments(current);
    return stripped.length > 0 ? stripped : current;
  }
  if (transform === "strip-suffix") return stripLegacyRankSymbol(current);
  return baseNickname.trim();
}

export const EMPTY_NICKNAME = "The transformed nickname would be empty.";

export const tooLong = (nickname: string): string =>
  `The transformed nickname would be ${nickname.length} characters, over Discord's limit of ${NICKNAME_MAX_LENGTH}.`;

type TransformUser = Pick<
  SyncUser,
  "userId" | "username" | "baseNickname" | "replaced"
>;

function transformRow(
  transform: Transform,
  user: TransformUser,
  member: Member | undefined,
): SyncRow {
  const row = { userId: user.userId, username: user.username };
  const none = { current: null, planned: null, reason: null };
  if (user.replaced) return { ...row, ...none, action: "replaced" };
  if (member === undefined) return { ...row, ...none, action: "missing" };
  if (member.isBot) return { ...row, ...none, action: "skipped_bot" };
  if (member.isOwner) return { ...row, ...none, action: "skipped_owner" };
  const current = baseNicknameFor(member).trim();
  const planned = transformNickname(transform, current, user.baseNickname);
  const shown = { ...row, current, planned };
  if (planned.length === 0) {
    return { ...shown, action: "failed", reason: EMPTY_NICKNAME };
  }
  if (planned.length > NICKNAME_MAX_LENGTH) {
    return { ...shown, action: "failed", reason: tooLong(planned) };
  }
  const action = planned === current ? "unchanged" : "change";
  return { ...shown, action, reason: null };
}

export function planTransform(
  transform: Transform,
  users: readonly TransformUser[],
  members: readonly Member[],
): SyncRow[] {
  const byId = new Map(members.map((member) => [member.userId, member]));
  return users.map((user) =>
    transformRow(transform, user, byId.get(user.userId)),
  );
}

export type SyncDivision = RoleDivision & PrefixDivision;

export interface ProjectedMember {
  readonly user: SyncUser;
  readonly stored: boolean;
  readonly divisionsChange: boolean;
}

const codes = (divisions: readonly PrefixDivision[]) =>
  divisions
    .map((d) => d.code)
    .toSorted()
    .join();

export function projectMembers(
  divisions: readonly SyncDivision[],
  members: readonly Member[],
  stored: readonly SyncUser[],
): ProjectedMember[] {
  const byId = new Map(stored.map((user) => [user.userId, user]));
  const tracked = new Set(
    divisions.filter((d) => d.discordRoleId !== null).map((d) => d.code),
  );
  return members
    .filter((member) => !member.isBot)
    .map((member) => {
      const found = byId.get(member.userId);
      const had = found?.divisions ?? [];
      const held = new Set(member.roleIds);
      const fromRoles = divisions.filter(
        (d) => d.discordRoleId !== null && held.has(d.discordRoleId),
      );
      const kept = had.filter((d) => !tracked.has(d.code));
      const before = had.filter((d) => tracked.has(d.code));
      const replaced = found?.replaced ?? false;
      const user: SyncUser = {
        userId: member.userId,
        username: member.username,
        baseNickname: found?.baseNickname ?? baseNicknameFor(member),
        divisions: replaced ? had : [...fromRoles, ...kept],
        replaced,
      };
      const divisionsChange = !replaced && codes(before) !== codes(fromRoles);
      return { user, stored: found !== undefined, divisionsChange };
    });
}
