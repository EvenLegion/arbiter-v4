import { expect, test } from "vitest";
import { buildMember } from "../../testing/fixtures.ts";
import { TIERS } from "../rank/policy.ts";
import { attendancePercent, defaultDecision, planAwarded } from "./policy.ts";

const hour = { actualSeconds: 3600, expectedMinutes: 60 };

test("exactly half the denominator is MERIT, one second less is NO_MERIT", () => {
  expect(defaultDecision(1800, hour)).toBe("MERIT");
  expect(defaultDecision(1799, hour)).toBe("NO_MERIT");
  const odd = { actualSeconds: 61, expectedMinutes: 60 };
  expect(defaultDecision(31, odd)).toBe("MERIT");
  expect(defaultDecision(30, odd)).toBe("NO_MERIT");
});

test("the denominator is the smaller of actual and expected", () => {
  const overran = { actualSeconds: 7200, expectedMinutes: 60 };
  expect(defaultDecision(1800, overran)).toBe("MERIT");
  expect(defaultDecision(1799, overran)).toBe("NO_MERIT");
  const short = { actualSeconds: 1200, expectedMinutes: 60 };
  expect(defaultDecision(600, short)).toBe("MERIT");
  expect(defaultDecision(599, short)).toBe("NO_MERIT");
});

test("zero duration is NO_MERIT", () => {
  const empty = { actualSeconds: 0, expectedMinutes: 60 };
  expect(defaultDecision(0, empty)).toBe("NO_MERIT");
  expect(defaultDecision(600, empty)).toBe("NO_MERIT");
});

test("planAwarded warns for a member who left, skips bots, and DMs only a member whose badge tier rose", () => {
  const ferrum = "1001";
  const roles = {
    roleIds: new Map([[TIERS[0]!.tier, ferrum]]),
    dividerRoleId: null,
  };
  const promoted = buildMember();
  const settled = buildMember({ roleIds: [ferrum] });
  const bot = buildMember({ isBot: true });
  const left = buildMember();
  const awarded = [promoted, settled, bot, left].map((m) => ({
    discordUserId: m.userId,
    points: 1,
  }));
  const totals = new Map([
    [promoted.userId, 1],
    [settled.userId, 7],
    [bot.userId, 1],
  ]);
  const plan = planAwarded(roles, awarded, [promoted, settled, bot], totals);
  expect(plan.badges).toEqual([
    {
      key: promoted.userId,
      label: `<@${promoted.userId}>`,
      total: 1,
      roleIds: [],
      left: false,
    },
    {
      key: left.userId,
      label: `<@${left.userId}>`,
      total: 0,
      roleIds: [],
      left: true,
    },
  ]);
  expect(plan.dms).toEqual([
    { key: promoted.userId, label: `<@${promoted.userId}>`, total: 1 },
  ]);
});

test("planAwarded names the badge this award crossed, from the total saved with it, when a later award raised the total again", () => {
  const roles = { roleIds: new Map<number, string>(), dividerRoleId: null };
  const member = buildMember();
  const crossed = TIERS[0]!.floor;
  const awarded = [
    { discordUserId: member.userId, points: 1, before: crossed - 1 },
  ];
  const totals = new Map([[member.userId, TIERS[1]!.floor]]);
  const plan = planAwarded(roles, awarded, [member], totals);
  expect(plan.dms).toEqual([
    { key: member.userId, label: `<@${member.userId}>`, total: crossed },
  ]);
});

const lasting = (minutes: number) => ({
  actualSeconds: minutes * 60,
  expectedMinutes: null,
});

test("the attendance percentage rounds down, so 50% appears only at the threshold", () => {
  expect(attendancePercent(3600, lasting(121))).toBe(49);
  expect(defaultDecision(3600, lasting(121))).toBe("NO_MERIT");
  expect(attendancePercent(87 * 60, lasting(150))).toBe(58);
  expect(attendancePercent(7200, lasting(60))).toBe(100);
});
