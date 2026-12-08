import { expect, test } from "vitest";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { buildMember } from "../../testing/fixtures.ts";
import { reconcileBadge, settleBadge } from "./reconcile.ts";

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

test("the new badge is added before the old one and the divider change", async () => {
  const { member, discord, ctx } = setup();
  await reconcileBadge(ctx, member, 6);
  expect(discord.calls.map(({ method, args }) => [method, args[1]])).toEqual([
    ["addRole", "aes-3"],
    ["removeRole", "ferrum-1"],
    ["addRole", "divider"],
  ]);
});

test("when the add fails, no role is removed", async () => {
  const { member, discord, ctx } = setup();
  discord.failNext("addRole", new DiscordError("permission"));
  await expect(reconcileBadge(ctx, member, 6)).rejects.toThrow(DiscordError);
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
  await settleBadge(ctx, member.userId, totalOf);
  expect(discord.data.members[0]?.roleIds).toEqual(["argentum-1"]);
});
