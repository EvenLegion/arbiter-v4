import { expect, test } from "vitest";
import { LEGACY_RANK_SYMBOLS } from "../nicknames/policy.ts";
import {
  divisionPrefixes,
  fitsNickname,
  HAS_PIPE,
  HAS_RANK_SYMBOL,
  HAS_SPACE,
  NAME_REQUIRED,
  normalizeRequestedName,
  OWNER_NAME,
  PREFIX_INCLUDED,
  requestRefusal,
} from "./policy.ts";

const prefixes = divisionPrefixes([
  { code: "LGN", displayNamePrefix: "LGN" },
  { code: "CMDN", displayNamePrefix: "CMD-N" },
  { code: "INT", displayNamePrefix: null },
]);

test.each([
  { raw: "Callsign", expected: { name: "Callsign", strippedPrefix: null } },
  { raw: "  Callsign  ", expected: { name: "Callsign", strippedPrefix: null } },
  {
    raw: "LGN | Callsign",
    expected: { name: "Callsign", strippedPrefix: "LGN" },
  },
  {
    raw: "cmd-n|Callsign",
    expected: { name: "Callsign", strippedPrefix: "cmd-n" },
  },
  {
    raw: "CMDN | Callsign",
    expected: { name: "Callsign", strippedPrefix: "CMDN" },
  },
  { raw: "", message: NAME_REQUIRED },
  { raw: "   ", message: NAME_REQUIRED },
  { raw: "XYZ | Callsign", message: PREFIX_INCLUDED },
  { raw: "LGN | ", message: PREFIX_INCLUDED },
  { raw: "| Callsign", message: PREFIX_INCLUDED },
  { raw: "LGN | Call|sign", message: HAS_PIPE },
  { raw: "Call sign", message: HAS_SPACE },
  { raw: "LGN | Call sign", message: HAS_SPACE },
  { raw: `Callsign${LEGACY_RANK_SYMBOLS[4]}`, message: HAS_RANK_SYMBOL },
  { raw: `Call${LEGACY_RANK_SYMBOLS[49]}sign`, message: HAS_RANK_SYMBOL },
])("normalizeRequestedName($raw)", ({ raw, expected, message }) => {
  expect(normalizeRequestedName(raw, prefixes)).toEqual(
    message === undefined ? { ok: true, ...expected } : { ok: false, message },
  );
});

const legionnaire = {
  id: 1,
  code: "LGN",
  kind: "LEGIONNAIRE",
  displayNamePrefix: "LGN",
} as const;

test.each([
  { name: "X".repeat(32), divisions: [], fits: true },
  { name: "X".repeat(33), divisions: [], fits: false },
  { name: "X".repeat(26), divisions: [legionnaire], fits: true },
  { name: "X".repeat(27), divisions: [legionnaire], fits: false },
])(
  "fitsNickname: $name.length characters with $divisions.length prefixes",
  ({ name, divisions, fits }) => {
    expect(fitsNickname(name, divisions)).toBe(fits);
  },
);

test("the server owner cannot request a name change; anyone else may", () => {
  expect(requestRefusal({ isOwner: true })).toBe(OWNER_NAME);
  expect(requestRefusal({ isOwner: false })).toBeUndefined();
});
