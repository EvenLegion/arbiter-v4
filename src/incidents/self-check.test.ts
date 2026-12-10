import { expect, test } from "vitest";
import { systemClock } from "../clock.ts";
import { badgeRoleEnvName, loadConfig } from "../config.ts";
import { FakeDiscord } from "../discord/fake.ts";
import type { ChannelAccess } from "../discord/port.ts";
import { TIERS } from "../features/rank/policy.ts";
import { createLog } from "../log.ts";
import type { Incident } from "./render.ts";
import {
  createSelfCheck,
  emojiFindings,
  pingRoleFindings,
  selfCheckIncident,
  setupFindings,
} from "./self-check.ts";

const PING = "300000000000000001";
const GOLD = "400000000000000001";
const [tier] = TIERS;
const open: ChannelAccess = {
  view: true,
  readHistory: true,
  send: true,
  startThreads: true,
  sendInThreads: true,
  embed: true,
  attach: true,
};

function check(discord: FakeDiscord) {
  const reported: Incident[] = [];
  const config = loadConfig({
    DATABASE_URL: "postgres://x/y",
    DISCORD_FAKE: "1",
    DISCORD_GUILD_ID: "200000000000000001",
    EVENT_PING_CHANNEL_ID: PING,
    ...(tier === undefined ? {} : { [badgeRoleEnvName(tier)]: GOLD }),
  });
  const selfCheck = createSelfCheck({
    discord,
    config,
    clock: systemClock,
    log: createLog("silent"),
    divisions: () => [],
    report: (incident) => reported.push(incident),
  });
  return { selfCheck, reported };
}

const gold = (manageable: boolean) => ({
  id: GOLD,
  name: "Gold",
  position: 9,
  manageable,
  managed: false,
});

test("a missing channel and a role above mine make one incident naming both; a clean guild makes none", async () => {
  const broken = check(
    new FakeDiscord({ channels: { "0": open }, roles: [gold(false)] }),
  );
  const findings = await broken.selfCheck.run();
  expect(findings).toHaveLength(2);
  expect(findings[0]).toContain("`EVENT_PING_CHANNEL_ID`");
  expect(findings[1]).toContain(`<@&${GOLD}>`);
  expect(broken.reported).toHaveLength(1);
  expect(broken.reported[0]?.key).toBe("self-check");

  const clean = check(
    new FakeDiscord({
      channels: { "0": open, [PING]: open },
      roles: [gold(true)],
    }),
  );
  expect(await clean.selfCheck.run()).toEqual([]);
  expect(clean.reported).toEqual([]);
});

const without = (right: keyof ChannelAccess) => ({ ...open, [right]: false });
const finding = (
  use: "link" | "send" | "threads" | "incidents",
  access: ChannelAccess | null,
) => setupFindings([{ variable: "X_ID", id: "1", use, access }], [], []);

test("each channel is checked for what it is used for", () => {
  expect(finding("link", without("send"))).toEqual([]);
  expect(finding("send", without("send"))).toEqual([
    "I cannot send messages in <#1> (`X_ID`).",
  ]);
  expect(finding("send", without("embed"))).toHaveLength(1);
  expect(finding("threads", without("readHistory"))).toEqual([
    "I cannot read message history in <#1> (`X_ID`).",
  ]);
  expect(finding("threads", without("send"))).toEqual([]);
  expect(finding("threads", without("embed"))).toHaveLength(1);
  expect(finding("incidents", without("attach"))).toEqual([
    "I cannot attach files in <#1> (`X_ID`).",
  ]);
  expect(finding("link", without("view"))).toEqual([
    "I cannot see <#1> (`X_ID`).",
  ]);
  expect(finding("send", null)[0]).toContain("is not a channel I can find");
});

test("a badge emoji I cannot find or that is animated is a finding", () => {
  const ids = new Map([
    [1, "1"],
    [2, "2"],
    [3, "3"],
  ]);
  const findings = emojiFindings(ids, [
    { id: "2", animated: true },
    { id: "3", animated: false },
  ]);
  expect(findings).toHaveLength(2);
  expect(findings[0]).toContain("is not one I can use");
  expect(findings[1]).toContain("is animated");
});

test("a long list of findings is cut to fit and says how many more are in the log", () => {
  const findings = Array.from(
    { length: 60 },
    (_, n) => `Problem ${n} ${"x".repeat(40)}.`,
  );
  const body = selfCheckIncident(findings, 0).body ?? "";
  expect(body.length).toBeLessThanOrEqual(1_900);
  expect(body).toMatch(/…and \d+ more in the log\.$/);
});

test("a first finding too long to fit is clipped, not dropped", () => {
  const body = selfCheckIncident(["y".repeat(3_000), "z"], 0).body ?? "";
  expect(body.split("\n")[0]).toMatch(/^- y+…$/);
  expect(body).toMatch(/…and 1 more in the log\.$/);
});

test("the error ping role is reported only when it names no role in the server", () => {
  const roles = [
    { id: "7", name: "Tech", position: 1, manageable: false, managed: false },
  ];
  expect(pingRoleFindings(undefined, roles)).toEqual([]);
  expect(pingRoleFindings("7", roles)).toEqual([]);
  expect(pingRoleFindings("8", roles)).toEqual([
    "`ERROR_PING_ROLE_ID` (8) is not a role in this server, so new problems in the error channel ping no one.",
  ]);
});
