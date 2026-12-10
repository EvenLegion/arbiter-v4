import {
  composeNickname,
  LEGACY_RANK_SYMBOLS,
  NICKNAME_MAX_LENGTH,
  type PrefixDivision,
} from "../nicknames/policy.ts";

import type { Refusal } from "../../actions/errors.ts";

export const REQUESTED_NAME_MAX_LENGTH = NICKNAME_MAX_LENGTH;
export const REASON_MAX_LENGTH = 200;

export const NAME_REQUIRED = "Requested name is required.";
export const PREFIX_INCLUDED =
  'Requested name is invalid. Do not include division prefixes. Use only your base nickname (no "|", spaces, or merit rank symbols).';
export const HAS_PIPE = "Requested name cannot contain `|`.";
export const HAS_SPACE = "Requested name cannot contain spaces.";
export const HAS_RANK_SYMBOL =
  "Requested name cannot contain merit rank symbols.";

export type Normalized =
  | {
      readonly ok: true;
      readonly name: string;
      readonly strippedPrefix: string | null;
    }
  | { readonly ok: false; readonly message: string };

export function divisionPrefixes(
  divisions: readonly Pick<PrefixDivision, "code" | "displayNamePrefix">[],
): string[] {
  return divisions
    .flatMap((d) => [d.displayNamePrefix, d.code])
    .filter((value): value is string => Boolean(value?.trim()));
}

export function normalizeRequestedName(
  raw: string,
  prefixes: readonly string[],
): Normalized {
  let name = raw.trim();
  if (name === "") return { ok: false, message: NAME_REQUIRED };
  let strippedPrefix: string | null = null;
  const separator = name.indexOf("|");
  if (separator >= 0) {
    const prefix = name.slice(0, separator).trim();
    const rest = name.slice(separator + 1).trim();
    const known = prefixes.map((p) => p.trim().toLowerCase());
    if (!known.includes(prefix.toLowerCase()) || rest === "") {
      return { ok: false, message: PREFIX_INCLUDED };
    }
    name = rest;
    strippedPrefix = prefix;
  }
  if (name.includes("|")) return { ok: false, message: HAS_PIPE };
  if (/\s/.test(name)) return { ok: false, message: HAS_SPACE };
  if (LEGACY_RANK_SYMBOLS.some((symbol) => name.includes(symbol))) {
    return { ok: false, message: HAS_RANK_SYMBOL };
  }
  return { ok: true, name, strippedPrefix };
}

export function fitsNickname(
  name: string,
  divisions: readonly PrefixDivision[],
): boolean {
  return composeNickname(name, divisions).length <= NICKNAME_MAX_LENGTH;
}

export const OWNER_NAME: Refusal = [
  "Discord does not let me change the server owner's nickname, so I cannot take a name change request from you. Nothing was sent.",
  "Change your nickname yourself in Discord with Edit Server Profile.",
];

export const requestRefusal = (member: {
  readonly isOwner: boolean;
}): Refusal | undefined => (member.isOwner ? OWNER_NAME : undefined);
