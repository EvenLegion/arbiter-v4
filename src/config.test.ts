import { expect, test } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

const env = {
  DATABASE_URL: "postgres://localhost/arbiter",
  DISCORD_FAKE: "1",
};

test("a tracking interval under 10 seconds is refused at startup", () => {
  expect(() =>
    loadConfig({ ...env, EVENT_TRACKING_INTERVAL_SECONDS: "9" }),
  ).toThrow(ConfigError);
  expect(
    loadConfig({ ...env, EVENT_TRACKING_INTERVAL_SECONDS: "10" }).events
      .trackingIntervalSeconds,
  ).toBe(10);
});
