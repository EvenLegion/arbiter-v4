import { expect, test } from "vitest";
import { z } from "zod";
import { DIVISION_CONTROLS } from "../features/divisions/controls.ts";
import { EVENT_CONTROLS } from "../features/events/controls.ts";
import { MEDAL_CONTROLS } from "../features/medals/controls.ts";
import { MERIT_CONTROLS } from "../features/merits/controls.ts";
import { NAME_CONTROLS } from "../features/names/controls.ts";
import { RANK_CONTROLS } from "../features/rank/controls.ts";
import { REPLACEMENT_CONTROLS } from "../features/replacement/controls.ts";
import { REVIEW_CONTROLS } from "../features/review/controls.ts";
import { ACTION_BUTTONS } from "../incidents/action-buttons.ts";
import { control, type Control } from "./control.ts";
import { parseCustomId } from "./custom-id.ts";

test("a control builds the custom ID it reads, and refuses one it cannot read as stale", () => {
  const page = control(
    "review:page",
    z.tuple([z.coerce.number().int()]).rest(z.string()),
  );
  const built = parseCustomId(page.id(3));
  expect(built).toEqual({ route: "review:page", args: ["3"] });
  expect(page.read(built!.args)).toEqual([3]);
  expect(page.read(["3", "extra"])).toEqual([3, "extra"]);
  expect(() => page.read(["x"])).toThrow(
    expect.objectContaining({ name: "UserError" }),
  );
});

const rebuilds = <Args extends readonly (string | number)[]>(
  of: Control<Args>,
) => ({
  route: of.route,
  rebuild: (args: readonly string[]) => of.id(...of.read(args)),
});

const SHIPPED = [
  ["events:start:42", rebuilds(EVENT_CONTROLS.start)],
  ["events:cancel:42", rebuilds(EVENT_CONTROLS.cancel)],
  ["events:ping:42", rebuilds(EVENT_CONTROLS.ping)],
  ["events:end:42", rebuilds(EVENT_CONTROLS.end)],
  ["review:page:42:3", rebuilds(REVIEW_CONTROLS.page)],
  ["review:submit:42:with", rebuilds(REVIEW_CONTROLS.submit)],
  [
    "review:decide:42:123456789012345678:MERIT:2",
    rebuilds(REVIEW_CONTROLS.decide),
  ],
  ["admin:retry:7:1", rebuilds(ACTION_BUTTONS.retry)],
  ["admin:show:7", rebuilds(ACTION_BUTTONS.show)],
  ["admin:cancel:7", rebuilds(ACTION_BUTTONS.cancel)],
  ["names:review:5:approve", rebuilds(NAME_CONTROLS.review)],
  ["names:edit:5", rebuilds(NAME_CONTROLS.edit)],
  ["names:rename:5:123456789012345678", rebuilds(NAME_CONTROLS.rename)],
  ["merits:page:123456789012345678:2", rebuilds(MERIT_CONTROLS.page)],
  ["merits:position:123456789012345678:2", rebuilds(MERIT_CONTROLS.position)],
  ["divisions:breakdown:2", rebuilds(DIVISION_CONTROLS.breakdown)],
  ["divisions:position:2", rebuilds(DIVISION_CONTROLS.position)],
  ["divisions:select:leave", rebuilds(DIVISION_CONTROLS.select)],
  ["medals:confirm:123456789012345678:42", rebuilds(MEDAL_CONTROLS.confirm)],
  [
    "replacement:confirm:123456789012345678:223456789012345678",
    rebuilds(REPLACEMENT_CONTROLS.confirm),
  ],
  ["rank:browse:2", rebuilds(RANK_CONTROLS.browse)],
] as const;

test("a merits page button without a member or a whole page is stale; a missing page is page 0, as it always was", () => {
  for (const args of [[], ["someone", "2"], ["123456789012345678", "two"]]) {
    expect(() => MERIT_CONTROLS.page.read(args)).toThrow(
      expect.objectContaining({ name: "UserError" }),
    );
  }
  expect(MERIT_CONTROLS.page.read(["123456789012345678"])).toEqual([
    "123456789012345678",
    0,
  ]);
});

test("a ladder page button that cannot be read opens page 1, as it always has", () => {
  expect(RANK_CONTROLS.browse.read(["x"])).toEqual([1]);
  expect(DIVISION_CONTROLS.breakdown.read([])).toEqual([1]);
});

test.each(SHIPPED)(
  "%s, as messages already in Discord carry it, reads and builds back the same",
  (raw, of) => {
    const parsed = parseCustomId(raw);
    expect(parsed?.route).toBe(of.route);
    expect(of.rebuild(parsed!.args)).toBe(raw);
  },
);
