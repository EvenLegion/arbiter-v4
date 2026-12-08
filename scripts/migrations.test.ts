import { expect, test } from "vitest";
import {
  controlsItsTransaction,
  forbiddenStatements,
  v3Enums,
} from "./migrations.ts";

const enums = v3Enums(`CREATE TYPE "DivisionKind" AS ENUM ('STAFF');`);

const DROP_COLUMN = `ALTER TABLE "Merit" DROP COLUMN "reason";`;

test("a migration that drops a column fails, and passes with a contract header", () => {
  expect(forbiddenStatements(DROP_COLUMN, enums)).toEqual(["drops a column"]);
  expect(
    forbiddenStatements(`-- contract: 4.2.0\n${DROP_COLUMN}`, enums),
  ).toEqual([]);
  expect(forbiddenStatements(`-- contract:\n${DROP_COLUMN}`, enums)).toEqual([
    "drops a column",
  ]);
});

test.each([
  [`DROP TABLE "Healthcheck" CASCADE;`, "drops a table"],
  [`ALTER TABLE "Merit" DROP "reason";`, "drops a column"],
  [`ALTER TABLE "User" RENAME COLUMN "a" TO "b";`, "renames something"],
  [
    `ALTER TABLE "Merit" ALTER COLUMN "reason" SET DATA TYPE varchar(10);`,
    "changes a column's type",
  ],
  [
    `ALTER TABLE "Merit" ALTER "reason" TYPE varchar(10);`,
    "changes a column's type",
  ],
  [`ALTER TABLE "Merit" ALTER COLUMN "reason" SET NOT NULL;`, "sets NOT NULL"],
  [`ALTER TYPE "DivisionKind" ADD VALUE 'NEW';`, "adds a value to a v3 enum"],
  [
    `ALTER TYPE "public"."DivisionKind" ADD VALUE 'NEW';`,
    "adds a value to a v3 enum",
  ],
  [`DELETE FROM "Healthcheck";`, "deletes rows"],
])("%s is refused", (sql, message) => {
  expect(forbiddenStatements(sql, enums)).toEqual([message]);
});

test("a comment marker inside a string does not hide the statements after it", () => {
  const sql = [
    `UPDATE "Merit" SET "reason" = '--';`,
    `ALTER TABLE "Merit" DROP COLUMN "reason";`,
    `UPDATE "User" SET "discordNickname" = 'member';`,
  ].join("\n");
  expect(forbiddenStatements(sql, enums)).toEqual(["drops a column"]);
});

test("an escaped quote in an E string or a quote in a dollar-quoted body hides nothing after it", () => {
  const escaped = [
    `UPDATE "Merit" SET "reason" = E'can\\'t';`,
    `ALTER TABLE "Merit" DROP COLUMN "reason";`,
    `UPDATE "User" SET "discordNickname" = 'member';`,
  ].join("\n");
  expect(forbiddenStatements(escaped, enums)).toEqual(["drops a column"]);
  const dollar = [
    `DO $$ BEGIN RAISE NOTICE 'don''t'; END $$;`,
    `DO $body$ BEGIN PERFORM 1; -- it's fine\n END $body$;`,
    `ALTER TABLE "Merit" DROP COLUMN "reason";`,
    `UPDATE "User" SET "discordNickname" = 'member';`,
  ].join("\n");
  expect(forbiddenStatements(dollar, enums)).toEqual(["drops a column"]);
});

test("additive statements, loosening, comments and strings pass", () => {
  const sql = [
    `-- We never DROP COLUMN here.`,
    `CREATE TABLE "Action" ("id" serial PRIMARY KEY, "note" text DEFAULT 'drop table x');`,
    `ALTER TABLE "Merit" ADD COLUMN "points" integer;`,
    `ALTER TABLE "Merit" DROP CONSTRAINT "Merit_userId_fkey";`,
    `ALTER TABLE "Merit" ALTER COLUMN "reason" DROP NOT NULL;`,
    `ALTER TABLE "Event" ALTER COLUMN "name" DROP DEFAULT;`,
    `CREATE TYPE "ActionStatus" AS ENUM ('QUEUED');`,
    `ALTER TYPE "ActionStatus" ADD VALUE 'RUNNING';`,
    `UPDATE "Merit" SET "points" = 1 WHERE "points" IS NULL;`,
  ].join("\n--> statement-breakpoint\n");
  expect(forbiddenStatements(sql, enums)).toEqual([]);
});

test("a migration that controls its own transaction is refused, a DO block is not", () => {
  expect(
    controlsItsTransaction(
      `BEGIN;\nALTER TABLE "Merit" ADD COLUMN "x" int;\nCOMMIT;`,
    ),
  ).toBe(true);
  expect(
    controlsItsTransaction(
      `CREATE INDEX CONCURRENTLY "i" ON "Merit"("userId");`,
    ),
  ).toBe(true);
  expect(
    controlsItsTransaction(
      `DO $$ BEGIN UPDATE "Merit" SET "points" = 1; END $$;\nALTER TABLE "Merit" ADD COLUMN "x" int;`,
    ),
  ).toBe(false);
});
