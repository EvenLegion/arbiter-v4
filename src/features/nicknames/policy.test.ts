import { expect, test } from "vitest";
import {
  buildNickname,
  LEGACY_RANK_SYMBOLS,
  NICKNAME_MAX_LENGTH,
  NicknameTooLong,
  planNickname,
  type NicknameSubject,
  type PrefixDivision,
} from "./policy.ts";

const division = (
  code: string,
  kind: PrefixDivision["kind"],
  displayNamePrefix: string | null = code,
): PrefixDivision => ({ code, kind, displayNamePrefix });

const legionnaire = division("LGN", "LEGIONNAIRE");

test.each([
  {
    case: "the highest-priority kind wins",
    divisions: [division("MAR", "MARINES"), division("RSV", "RESERVE")],
    expected: "RSV | Callsign",
  },
  {
    case: "a code in the code priority wins within a kind",
    divisions: [division("SEC", "STAFF"), division("CMD", "STAFF")],
    expected: "CMD | Callsign",
  },
  {
    case: "CENT never supplies the prefix",
    divisions: [division("CENT", "SPECIAL"), legionnaire],
    expected: "LGN | Callsign",
  },
  {
    case: "a division without a prefix is passed over",
    divisions: [division("INT", "INITIATE", null), legionnaire],
    expected: "LGN | Callsign",
  },
  {
    case: "no rank symbol is appended",
    divisions: [legionnaire],
    expected: "LGN | Callsign",
  },
  { case: "no division leaves the base", divisions: [], expected: "Callsign" },
])("buildNickname: $case", ({ divisions, expected }) => {
  expect(buildNickname("Callsign", divisions)).toBe(expected);
});

test.each([0, 19, 20, 34, 35, 36, 49])(
  "buildNickname strips legacy rank symbol %i",
  (index) => {
    expect(LEGACY_RANK_SYMBOLS).toHaveLength(50);
    expect(buildNickname(`Callsign ${LEGACY_RANK_SYMBOLS[index]}`, [])).toBe(
      "Callsign",
    );
  },
);

test("buildNickname leaves a name without a legacy symbol unchanged", () => {
  expect(buildNickname("Callsign 51", [])).toBe("Callsign 51");
});

test("buildNickname accepts exactly the limit and refuses one more, never truncating", () => {
  const fits = "X".repeat(NICKNAME_MAX_LENGTH - "LGN | ".length);
  expect(buildNickname(fits, [legionnaire])).toBe(`LGN | ${fits}`);
  expect(() => buildNickname(`${fits}X`, [legionnaire])).toThrow(
    NicknameTooLong,
  );
});

const subject = (over: Partial<NicknameSubject> = {}): NicknameSubject => ({
  isOwner: false,
  isStaff: false,
  nickname: null,
  baseNickname: "Callsign",
  divisions: [legionnaire],
  ...over,
});

test.each([
  {
    case: "the server owner is skipped",
    member: subject({ isOwner: true }),
    includeStaff: true,
    expected: { kind: "skip", reason: "owner" },
  },
  {
    case: "staff are skipped unless asked",
    member: subject({ isStaff: true }),
    includeStaff: false,
    expected: { kind: "skip", reason: "staff" },
  },
  {
    case: "staff are planned when asked",
    member: subject({ isStaff: true }),
    includeStaff: true,
    expected: { kind: "set", nickname: "LGN | Callsign" },
  },
  {
    case: "a matching nickname is unchanged",
    member: subject({ nickname: "LGN | Callsign" }),
    includeStaff: false,
    expected: { kind: "unchanged", nickname: "LGN | Callsign" },
  },
] as const)("planNickname: $case", ({ member, includeStaff, expected }) => {
  expect(planNickname(member, { includeStaff })).toEqual(expected);
});
