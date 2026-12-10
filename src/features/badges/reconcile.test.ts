import { expect, test } from "vitest";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { buildMember } from "../../testing/fixtures.ts";
import { planBadge, planBadges } from "./policy.ts";
import {
  BADGE_REASONS,
  reconcileBadge,
  settleBadge,
  settleBadges,
} from "./reconcile.ts";

const reason = BADGE_REASONS.manualMerit;

const badges = {
  roleIds: new Map([
    [1, "ferrum-1"],
    [6, "aes-3"],
  ]),
  dividerRoleId: "divider",
};

function setup() {
  const member = buildMember({ roleIds: ["ferrum-1"] });
  const discord = new FakeDiscord({ members: [member] });
  return { member, discord, ctx: { config: { badges }, discord } };
}

test("the new badge is added before the old one and the divider change, each with the cause's reason", async () => {
  const { member, discord, ctx } = setup();
  await reconcileBadge(ctx, member, 6, reason);
  expect(discord.calls.map(({ method, args }) => [method, ...args])).toEqual([
    ["addRole", member.userId, "aes-3", reason],
    ["removeRole", member.userId, "ferrum-1", reason],
    ["addRole", member.userId, "divider", reason],
  ]);
});

test("when the add fails, no role is removed", async () => {
  const { member, discord, ctx } = setup();
  discord.failNext("addRole", new DiscordError("permission"));
  await expect(reconcileBadge(ctx, member, 6, reason)).rejects.toThrow(
    DiscordError,
  );
  expect(discord.calls).toEqual([]);
  expect(discord.data.members[0]?.roleIds).toEqual(["ferrum-1"]);
});

test("settling re-reads after a change, so a total that moved meanwhile leaves one badge", async () => {
  const member = buildMember();
  const discord = new FakeDiscord({ members: [member] });
  const ctx = {
    config: {
      badges: {
        roleIds: new Map([
          [4, "aes-1"],
          [7, "argentum-1"],
        ]),
        dividerRoleId: null,
      },
    },
    discord,
  };
  const totals = [4, 8];
  const totalOf = () => Promise.resolve(totals.shift() ?? 8);
  await settleBadge(ctx, member.userId, totalOf, reason);
  expect(discord.data.members[0]?.roleIds).toEqual(["argentum-1"]);
});

test("the plan for 200 members of whom 40 need a change has 40 items (plus a replaced account losing its badge), and none on a second pass", async () => {
  const totals = new Map<string, number>();
  const members = Array.from({ length: 200 }, (_, n) => {
    const member = buildMember({ roleIds: ["cosmetic"] });
    const total = 1 + (n % 10);
    totals.set(member.userId, total);
    if (n % 5 === 0) return member;
    const plan = planBadge(badges, total, []);
    const held = plan.kind === "off" ? [] : [plan.add, plan.addDivider];
    const roleIds = [...member.roleIds, ...held.filter((id) => id !== null)];
    return { ...member, roleIds };
  });
  const bot = buildMember({ isBot: true });
  const replaced = buildMember({ roleIds: ["aes-3", "divider"] });
  totals.set(replaced.userId, 50);
  const discord = new FakeDiscord({ members: [...members, bot, replaced] });
  const ctx = { config: { badges }, discord };
  const skip = new Set([replaced.userId]);

  const first = planBadges(badges, await discord.listMembers(), totals, skip);
  const items = first.members.filter((member) => member.change);
  expect(first.members).toHaveLength(201);
  expect(first.replaced).toBe(1);
  expect(items).toHaveLength(41);
  expect(items.find((m) => m.userId === replaced.userId)).toMatchObject({
    total: 0,
    action: "remove",
    divider: "remove",
  });

  for (const item of items) {
    const member = { userId: item.userId, roleIds: item.badgeRoleIds };
    await reconcileBadge(ctx, { ...member, isBot: false }, item.total, reason);
  }
  const second = planBadges(badges, await discord.listMembers(), totals, skip);
  expect(second.members.filter((member) => member.change)).toEqual([]);
});

test("settling a batch re-reads after a change, so a total that moved leaves one badge, and a member who left is skipped", async () => {
  const member = buildMember();
  const left = buildMember();
  const discord = new FakeDiscord({ members: [member] });
  const ctx = {
    config: {
      badges: {
        roleIds: new Map([
          [4, "aes-1"],
          [7, "argentum-1"],
        ]),
        dividerRoleId: null,
      },
    },
    discord,
  };
  const totals = [4, 8];
  const totalsOf = () =>
    Promise.resolve(new Map([[member.userId, totals.shift() ?? 8]]));
  await settleBadges(ctx, [member.userId, left.userId], totalsOf, reason);
  expect(discord.data.members[0]?.roleIds).toEqual(["argentum-1"]);
  expect(discord.calls.some((call) => call.args[0] === left.userId)).toBe(
    false,
  );
});
