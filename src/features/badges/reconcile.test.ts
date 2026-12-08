import { expect, test } from "vitest";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { buildMember } from "../../testing/fixtures.ts";
import { reconcileBadge } from "./reconcile.ts";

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
