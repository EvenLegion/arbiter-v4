import { Writable } from "node:stream";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { expect, test } from "vitest";
import { createLog } from "./log.ts";

test("a failed query is logged without its values", () => {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const log = createLog("info", destination);
  const reset = Object.assign(new Error("read ECONNRESET"), {
    code: "ECONNRESET",
  });
  const failed = new DrizzleQueryError(
    'insert into "Action" ("replyToken") values ($1)',
    ["SECRET-TOKEN-123"],
    reset,
  );

  log.error({ err: new Error("Recording failed", { cause: failed }) }, "x");
  log.error({ err: [failed, reset] }, "y");
  log.error({ err: new AggregateError([failed], "Both failed") }, "z");

  expect(lines.join("")).not.toContain("SECRET-TOKEN-123");
  expect(lines.join("")).toContain('insert into \\"Action\\"');
  expect(lines.join("")).toContain("read ECONNRESET");
});
