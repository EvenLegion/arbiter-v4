import { expect, test } from "vitest";
import {
  buildNickname,
  composeNickname,
  LEGACY_RANK_SYMBOLS,
  NICKNAME_MAX_LENGTH,
  NicknameTooLong,
  needsApply,
  planNickname,
  planSync,
  staleNicknames,
  type NicknameSubject,
  type PrefixDivision,
  type SyncMember,
  type SyncUser,
} from "./policy.ts";

let nextId = 1;
const division = (
  code: string,
  kind: PrefixDivision["kind"],
  displayNamePrefix: string | null = code,
): PrefixDivision => ({ id: nextId++, code, kind, displayNamePrefix });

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

const stored = (userId: string, over: Partial<SyncUser> = {}): SyncUser => ({
  userId,
  username: `user${userId}`,
  baseNickname: `Name${userId}`,
  divisions: [legionnaire],
  replaced: false,
  ...over,
});

const present = (
  userId: string,
  nickname: string | null,
  over: Partial<SyncMember> = {},
): SyncMember => ({
  userId,
  nickname,
  isBot: false,
  isOwner: false,
  isStaff: false,
  ...over,
});

test("planSync applies only to members whose nickname differs, and fails one that would be too long", () => {
  const long = "X".repeat(NICKNAME_MAX_LENGTH);
  const users = [
    stored("1"),
    stored("2"),
    stored("3", { baseNickname: long }),
    stored("4"),
  ];
  const members = [
    present("1", "LGN | Name1"),
    present("2", "Name2"),
    present("3", null),
    present("4", null),
  ];
  const rows = planSync(users, members, { includeStaff: false });
  expect(rows.map((row) => [row.userId, row.action])).toEqual([
    ["1", "unchanged"],
    ["2", "change"],
    ["3", "failed"],
    ["4", "change"],
  ]);
  expect(rows.filter(needsApply).map((row) => row.userId)).toEqual([
    "2",
    "3",
    "4",
  ]);
  expect(rows[2]?.reason).toBe(new NicknameTooLong(`LGN | ${long}`).message);
});

test("planSync skips staff unless they are included", () => {
  const users = [stored("1")];
  const members = [present("1", "Name1", { isStaff: true })];
  expect(planSync(users, members, { includeStaff: false })[0]?.action).toBe(
    "skipped_staff",
  );
  expect(planSync(users, members, { includeStaff: true })[0]).toMatchObject({
    action: "change",
    current: "Name1",
    planned: "LGN | Name1",
  });
});

test("planSync counts a stored user who is not in the server as missing", () => {
  const rows = planSync([stored("1"), stored("2")], [present("2", null)], {
    includeStaff: false,
  });
  expect(rows.map((row) => row.action)).toEqual(["missing", "change"]);
  expect(rows.filter(needsApply)).toHaveLength(1);
});

test("planSync leaves replaced accounts, bots and the server owner alone", () => {
  const users = [stored("1", { replaced: true }), stored("2"), stored("3")];
  const members = [
    present("1", "Old"),
    present("2", "Bot", { isBot: true }),
    present("3", "Owner", { isOwner: true }),
  ];
  const rows = planSync(users, members, { includeStaff: true });
  expect(rows.map((row) => row.action)).toEqual([
    "replaced",
    "skipped_bot",
    "skipped_owner",
  ]);
  expect(rows.filter(needsApply)).toEqual([]);
});

test("staleNicknames keeps only written members whose computed nickname moved since, if it fits and they are not replaced", () => {
  const long = "X".repeat(NICKNAME_MAX_LENGTH);
  const users = [
    stored("1"),
    stored("2", { divisions: [] }),
    stored("3", { divisions: [], replaced: true }),
    stored("4", { baseNickname: long }),
  ];
  const written = new Map([
    ["1", "LGN | Name1"],
    ["2", "LGN | Name2"],
    ["3", "LGN | Name3"],
    ["4", "Name4"],
  ]);
  expect([...staleNicknames(users, written)]).toEqual([["2", "Name2"]]);
});

test("of two divisions with the same priority, the lower division ID gives the prefix, whatever the order", () => {
  const leave = {
    id: 11,
    code: "SOL",
    kind: "STAFF",
    displayNamePrefix: "SOL",
  } as const;
  const praetor = {
    id: 12,
    code: "PRA",
    kind: "STAFF",
    displayNamePrefix: "CMD ★",
  } as const;
  expect(composeNickname("Pilot", [leave, praetor])).toBe("SOL | Pilot");
  expect(composeNickname("Pilot", [praetor, leave])).toBe("SOL | Pilot");
});
