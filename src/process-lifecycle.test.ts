import { expect, test } from "vitest";
import { createLog } from "./log.ts";
import { createProcessLifecycle } from "./process-lifecycle.ts";

test("a signal stops ingress first, then timers, settles, hands work back, posts, closes and exits", async () => {
  const calls: string[] = [];
  const exited = Promise.withResolvers<number>();
  const lifecycle = createProcessLifecycle({
    log: createLog("silent"),
    version: "4.0.0",
    exit: (code) => {
      calls.push(`exit ${code}`);
      exited.resolve(code);
    },
    ready: {
      mark: () => calls.push("ready"),
      clear: () => calls.push("not ready"),
    },
  });
  lifecycle.announceWith(async (incident) => {
    calls.push(`post ${incident.title}`);
    await Promise.resolve();
    calls.push("posted");
  });
  await lifecycle.run({
    openIngress: () => {
      calls.push("ingress on");
      return () => calls.push("ingress off");
    },
    start: async () => {
      calls.push("start");
    },
    goLive: () => calls.push("timers on"),
    wentLive: () => calls.push("went live"),
    abandonWork: () => calls.push("abandon"),
    stopTimers: () => calls.push("timers off"),
    settle: async () => {
      calls.push("settle");
      return 0;
    },
    stopWork: async () => {
      calls.push("hand back");
      return 2;
    },
    close: async () => {
      calls.push("close");
      await Promise.resolve();
      calls.push("closed");
    },
  });
  lifecycle.signal("SIGTERM");
  lifecycle.signal("SIGTERM");
  expect(await exited.promise).toBe(0);
  expect(calls).toEqual([
    "ingress on",
    "start",
    "timers on",
    "ready",
    "went live",
    "ingress off",
    "not ready",
    "timers off",
    "settle",
    "hand back",
    "post Arbiter 4.0.0 is stopping. Handed back 2 actions.",
    "posted",
    "close",
    "closed",
    "exit 0",
  ]);
});
