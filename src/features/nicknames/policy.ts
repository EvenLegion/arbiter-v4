import { UserError } from "../../actions/errors.ts";
import type { DivisionKind } from "../members/policy.ts";

export const NICKNAME_MAX_LENGTH = 32;

export interface PrefixDivision {
  readonly id: number;
  readonly code: string;
  readonly kind: DivisionKind;
  readonly displayNamePrefix: string | null;
}

const PREFIX_PRIORITY: readonly ((division: PrefixDivision) => boolean)[] = [
  (d) => d.kind === "INITIATE",
  (d) => d.kind === "RESERVE",
  (d) => d.kind === "STAFF",
  (d) => d.kind === "SPECIAL" && d.code !== "CENT",
  (d) => d.kind === "LANCEARIUS",
  (d) => d.kind === "NAVY",
  (d) => d.kind === "MARINES",
  (d) => d.kind === "SUPPORT",
  (d) => d.kind === "LEGIONNAIRE",
];

const CODE_PRIORITY = ["QRM", "CMDN", "CMDM", "CMDS", "CMD"];

const RANK_SYMBOL_RANGES = [
  { from: 1, to: 20, offset: 9311 },
  { from: 21, to: 35, offset: 12860 },
  { from: 36, to: 50, offset: 12941 },
];

export const LEGACY_RANK_SYMBOLS: readonly string[] =
  RANK_SYMBOL_RANGES.flatMap(({ from, to, offset }) =>
    Array.from({ length: to - from + 1 }, (_, i) =>
      String.fromCodePoint(offset + from + i),
    ),
  );

export class NicknameTooLong extends UserError {
  readonly nickname: string;

  constructor(nickname: string) {
    super(
      `The nickname "${nickname}" would be ${nickname.length} characters, over Discord's limit of ${NICKNAME_MAX_LENGTH}.`,
      "Choose a shorter base nickname.",
    );
    this.nickname = nickname;
  }
}

export function stripPrefixSegments(value: string): string {
  return value
    .trim()
    .replace(/^(?:[^|]+\|\s*)+/u, "")
    .trim();
}

export function stripLegacyRankSymbol(value: string): string {
  const trimmed = value.trimEnd();
  const symbol = LEGACY_RANK_SYMBOLS.find((s) => trimmed.endsWith(` ${s}`));
  if (symbol === undefined) return trimmed;
  return trimmed.slice(0, -(symbol.length + 1)).trimEnd();
}

function prefixDivision(
  divisions: readonly PrefixDivision[],
): PrefixDivision | undefined {
  for (const hasPriority of PREFIX_PRIORITY) {
    const matching = divisions
      .filter((d) => hasPriority(d) && Boolean(d.displayNamePrefix))
      .toSorted((a, b) => a.id - b.id);
    const byCode = CODE_PRIORITY.map((code) =>
      matching.find((d) => d.code === code),
    ).find((d) => d !== undefined);
    const chosen = byCode ?? matching[0];
    if (chosen !== undefined) return chosen;
  }
  return undefined;
}

export function composeNickname(
  baseNickname: string,
  divisions: readonly PrefixDivision[],
): string {
  const prefix = prefixDivision(divisions)?.displayNamePrefix;
  return stripLegacyRankSymbol(
    prefix ? `${prefix} | ${baseNickname}` : baseNickname,
  );
}

export function buildNickname(
  baseNickname: string,
  divisions: readonly PrefixDivision[],
): string {
  const nickname = composeNickname(baseNickname, divisions);
  if (nickname.length > NICKNAME_MAX_LENGTH)
    throw new NicknameTooLong(nickname);
  return nickname;
}

export interface NicknameSubject {
  readonly isOwner: boolean;
  readonly isStaff: boolean;
  readonly nickname: string | null;
  readonly baseNickname: string;
  readonly divisions: readonly PrefixDivision[];
}

export type NicknamePlan =
  | { readonly kind: "skip"; readonly reason: "staff" | "owner" }
  | { readonly kind: "unchanged"; readonly nickname: string }
  | { readonly kind: "set"; readonly nickname: string };

type PlanOrTooLong =
  NicknamePlan | { readonly kind: "too_long"; nickname: string };

function nicknamePlan(
  member: NicknameSubject,
  { includeStaff }: { includeStaff: boolean },
): PlanOrTooLong {
  if (member.isStaff && !includeStaff) return { kind: "skip", reason: "staff" };
  if (member.isOwner) return { kind: "skip", reason: "owner" };
  const nickname = composeNickname(member.baseNickname, member.divisions);
  if (nickname.length > NICKNAME_MAX_LENGTH)
    return { kind: "too_long", nickname };
  if (member.nickname === nickname) return { kind: "unchanged", nickname };
  return { kind: "set", nickname };
}

export function planNickname(
  member: NicknameSubject,
  options: { includeStaff: boolean },
): NicknamePlan {
  const plan = nicknamePlan(member, options);
  if (plan.kind === "too_long") throw new NicknameTooLong(plan.nickname);
  return plan;
}

export interface SyncUser {
  readonly userId: string;
  readonly username: string;
  readonly baseNickname: string;
  readonly divisions: readonly PrefixDivision[];
  readonly replaced: boolean;
}

export interface SyncMember {
  readonly userId: string;
  readonly nickname: string | null;
  readonly isBot: boolean;
  readonly isOwner: boolean;
  readonly isStaff: boolean;
}

export const SYNC_ACTIONS = [
  "change",
  "failed",
  "unchanged",
  "skipped_staff",
  "skipped_owner",
  "skipped_bot",
  "replaced",
  "missing",
] as const;

export type SyncAction = (typeof SYNC_ACTIONS)[number];

export interface SyncRow {
  readonly userId: string;
  readonly username: string;
  readonly action: SyncAction;
  readonly current: string | null;
  readonly planned: string | null;
  readonly reason: string | null;
}

function syncRow(
  user: SyncUser,
  member: SyncMember | undefined,
  includeStaff: boolean,
): SyncRow {
  const row = { userId: user.userId, username: user.username };
  const current = member?.nickname ?? null;
  const none = { current, planned: null, reason: null };
  if (user.replaced) return { ...row, ...none, action: "replaced" };
  if (member === undefined) return { ...row, ...none, action: "missing" };
  if (member.isBot) return { ...row, ...none, action: "skipped_bot" };
  const plan = nicknamePlan({ ...member, ...user }, { includeStaff });
  if (plan.kind === "skip") {
    const action = plan.reason === "staff" ? "skipped_staff" : "skipped_owner";
    return { ...row, ...none, action };
  }
  if (plan.kind === "too_long") {
    const reason = new NicknameTooLong(plan.nickname).message;
    return {
      ...row,
      current,
      planned: plan.nickname,
      reason,
      action: "failed",
    };
  }
  const action = plan.kind === "set" ? "change" : "unchanged";
  return { ...row, current, planned: plan.nickname, reason: null, action };
}

export function planSync(
  users: readonly SyncUser[],
  members: readonly SyncMember[],
  { includeStaff }: { includeStaff: boolean },
): SyncRow[] {
  const byId = new Map(members.map((member) => [member.userId, member]));
  return users.map((user) =>
    syncRow(user, byId.get(user.userId), includeStaff),
  );
}

export const needsApply = (row: SyncRow): boolean =>
  row.action === "change" || row.action === "failed";

export type SyncCounts = Record<SyncAction, number>;

export function countSync(rows: readonly SyncRow[]): SyncCounts {
  const counts: SyncCounts = {
    change: 0,
    failed: 0,
    unchanged: 0,
    skipped_staff: 0,
    skipped_owner: 0,
    skipped_bot: 0,
    replaced: 0,
    missing: 0,
  };
  for (const row of rows) counts[row.action] += 1;
  return counts;
}

export function staleNicknames(
  users: readonly SyncUser[],
  written: ReadonlyMap<string, string>,
): Map<string, string> {
  const stale = new Map<string, string>();
  for (const user of users) {
    const nickname = composeNickname(user.baseNickname, user.divisions);
    const fits = nickname.length <= NICKNAME_MAX_LENGTH;
    if (!user.replaced && fits && nickname !== written.get(user.userId)) {
      stale.set(user.userId, nickname);
    }
  }
  return stale;
}
