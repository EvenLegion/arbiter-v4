import { expect, test } from "vitest";
import { settableClock } from "../../clock.ts";
import { FakeDiscord } from "../../discord/fake.ts";
import { DiscordError } from "../../discord/port.ts";
import { buildMember } from "../../testing/fixtures.ts";
import { memberEventAction } from "./actions.ts";
import { createEchoFilter, ECHO_WINDOW_MS } from "./echo.ts";

function setup() {
  const clock = settableClock(new Date("2026-12-08T12:00:00.000Z"));
  const echoes = createEchoFilter(clock);
  const discord = echoes.watch(new FakeDiscord()).as("background");
  return { clock, echoes, discord };
}

test("a role change the bot just made is an echo, once", async () => {
  const { echoes, discord } = setup();
  await discord.addRole("u1", "badge", "sync");
  await discord.removeRole("u1", "old", "sync");
  const change = { userId: "u1", added: ["badge"], removed: ["old"] };
  expect(echoes.isEcho(change)).toBe(true);
  expect(echoes.isEcho(change)).toBe(false);
});

test("a change the bot did not make, or made over a minute ago, is not an echo", async () => {
  const { clock, echoes, discord } = setup();
  await discord.addRole("u1", "badge", "sync");
  const not = (userId: string, added: string[], removed: string[]) =>
    expect(echoes.isEcho({ userId, added, removed })).toBe(false);
  not("u1", ["badge", "navy"], []);
  not("u1", [], ["badge"]);
  not("u2", ["badge"], []);
  clock.advance(ECHO_WINDOW_MS + 1);
  not("u1", ["badge"], []);
});

test("a role edit Discord rejected is not remembered", async () => {
  const fake = new FakeDiscord();
  const echoes = createEchoFilter(settableClock(new Date()));
  fake.failNext("addRole", new DiscordError("permission"));
  await expect(
    echoes.watch(fake).addRole("u1", "badge", "sync"),
  ).rejects.toThrow("permission");
  expect(echoes.isEcho({ userId: "u1", added: ["badge"], removed: [] })).toBe(
    false,
  );
});

test("a role change with no earlier copy of the member asks for a full reconcile, even when it matches an echo", async () => {
  const { echoes, discord } = setup();
  await discord.addRole("u1", "badge", "sync");
  const member = buildMember({ userId: "u1", roleIds: ["badge"] });
  const event = {
    type: "memberRolesChanged",
    member,
    added: ["badge"],
    removed: [],
    unknownBefore: true,
  } as const;
  expect(memberEventAction(event, echoes)?.input).toEqual({
    userId: "u1",
    added: [],
    removed: [],
  });
  expect(echoes.isEcho({ userId: "u1", added: ["badge"], removed: [] })).toBe(
    false,
  );
});
