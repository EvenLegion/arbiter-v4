import { UserError } from "../../actions/errors.ts";
import type { DivisionKind } from "../members/policy.ts";

export const NICKNAME_MAX_LENGTH = 32;

export interface PrefixDivision {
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
      `The nickname "${nickname}" would be ${nickname.length} characters, over Discord's limit of ${NICKNAME_MAX_LENGTH}. Choose a shorter base nickname.`,
    );
    this.nickname = nickname;
  }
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
    const matching = divisions.filter(
      (d) => hasPriority(d) && Boolean(d.displayNamePrefix),
    );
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

export function planNickname(
  member: NicknameSubject,
  { includeStaff }: { includeStaff: boolean },
): NicknamePlan {
  if (member.isStaff && !includeStaff) return { kind: "skip", reason: "staff" };
  if (member.isOwner) return { kind: "skip", reason: "owner" };
  const nickname = buildNickname(member.baseNickname, member.divisions);
  if (member.nickname === nickname) return { kind: "unchanged", nickname };
  return { kind: "set", nickname };
}
